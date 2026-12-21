-- =============================================================================
-- EML-04 / owner (783) א follow-up: answers (806) א, (807) ב, (808) ג for the forward of a customer's reply
-- =============================================================================
-- Owner, 21 December 2026: "806 א, ובלי אחראי שרואה: לבעלים ולמנהלי המערכת. 807 ב. 808 ג, עם שורה קבועה בתחתית המייל
-- שמסבירה שתשובה מהתיבה האישית לא נרשמת במקסוז אלא בהעתק לכתובת ה-BCC של הנציג."
--
-- (806) א: the reply goes to the token's person while an active member who reads the record, else the deal's owner, else the
--   record's owner, while an active non-viewer member who reads it (021548's order, unchanged), and when none of those reads
--   it, to the business's active owners and admins, each judged by app.email_forward_reads, oldest membership first, at
--   most 5 (the rest counted `capped`). The caps of 021548 (10 forwards a sent email, 50 a person a business day) apply per
--   person. app.email_reply_forward_send does it; 021548's app.email_reply_forward_queue is now its thin wrapper (no caller).
-- (807) ב: a reply (reply+ token) to a business that cannot write (app.org_writable false) but still exists and is not
--   cancelled (read-only, suspended, waiting for ADM-03's deletion: app.email_reply_forward_open) is NOT stored: no
--   public.messages or public.email_messages row, no attachments. It IS forwarded by the same person rule. Its subject, text,
--   sender verdict and the record it belongs to wait server-only on the forward rows (app.email_reply_forwards, no grants),
--   one row per person; the queue payload is ids only ({forward_id, user_id}; app.job_payload_ok accepts it beside 021548's
--   {message_id, user_id}). The text is emptied when the composer refuses (final) and by the upkeep
--   (app.email_reply_forwards_upkeep, pg_cron crm-email-forward-upkeep, hourly) once the job ended (done, dead, refused or
--   gone), so a sent forward's text is gone within the hour; never a row delete. A cancelled or deleted business stays
--   dropped and counted (`not_taken`), and BCC (bcc-) and leads- mail to a business that cannot write stay as before (not
--   stored). The token's 180 days and the caps apply. Independent review: `forwarded` only when at least one forward was
--   queued; else `not_kept`, counted `forward_none` in app.email_inbound_drop_days (one more column, logged with the others
--   by app.flush_email_inbound_drops); the upkeep also empties any row older than 7 days. Delta review: the first cap (10)
--   bounds the REPLIES to one sent email that are forwarded in a business day (distinct replies: a stored inbound message,
--   or one call on the unstored (807) path, `reply_id` on the forward rows), not forward rows, so one reply fanned out to
--   the owners and admins counts once; a reply past it is counted `capped` for each person it would have reached. Judged
--   under one lock per business and sent email. The 50 forwards a person a business day stay.
-- (808) ג: the forward goes out in the business's name with Reply-To = the customer's address (the reply's Reply-To when
--   it had one, else its From; kept server-only on the forward row, emptied with the text) only when it is a plain address
--   (app.email_address_ok); else no Reply-To. public.email_forward_compose also answers `stored` (false for (807)) and
--   `bcc_local_part`: the person's own bcc- address while it is active, the person an active non-viewer member and the plan
--   holds `email_inbound` (public.email_bcc_address's rule; never made here). The app (forward-email.ts, `forward-draft-2`,
--   DRAFT) ends the email with the fixed line that a reply from the personal mailbox is not recorded in Mexuz unless the
--   person's BCC address (with INBOUND_EMAIL_DOMAIN) is copied. The composer now serves a business that cannot write too,
--   while app.email_reply_forward_open holds.
-- The new foreign keys are added NOT VALID here and validated in 021553 (RVW-136). No destructive statement, no row removal
-- (the old primary key is replaced: message_id stays, unique per person); every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The forward rows: one per person; the text of a reply that was not stored, server-only, until the job ends
-- ----------------------------------------------------------------------------
alter table app.email_reply_forwards add column if not exists id uuid not null default gen_random_uuid();
alter table app.email_reply_forwards add column if not exists lead_id uuid;
alter table app.email_reply_forwards add column if not exists contact_id uuid;
alter table app.email_reply_forwards add column if not exists subject text;
alter table app.email_reply_forwards add column if not exists body text;
alter table app.email_reply_forwards add column if not exists sender_verified boolean;
alter table app.email_reply_forwards add column if not exists reply_address text;
alter table app.email_reply_forwards add column if not exists emptied_at timestamptz;
-- the reply a forward row belongs to (one id per reply; the message id when stored); rows of 021548 read their message id
alter table app.email_reply_forwards add column if not exists reply_id uuid;
alter table app.email_reply_forwards drop constraint if exists email_reply_forwards_pkey;
alter table app.email_reply_forwards alter column message_id drop not null;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'email_reply_forwards_id_pkey'
                   and conrelid = 'app.email_reply_forwards'::regclass) then
    alter table app.email_reply_forwards add constraint email_reply_forwards_id_pkey primary key (id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'email_reply_forwards_message_user_key'
                   and conrelid = 'app.email_reply_forwards'::regclass) then
    alter table app.email_reply_forwards add constraint email_reply_forwards_message_user_key unique (message_id, user_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'email_reply_forwards_lead_fk'
                   and conrelid = 'app.email_reply_forwards'::regclass) then
    alter table app.email_reply_forwards add constraint email_reply_forwards_lead_fk
      foreign key (organization_id, lead_id) references public.leads (organization_id, id) on delete cascade not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'email_reply_forwards_contact_fk'
                   and conrelid = 'app.email_reply_forwards'::regclass) then
    alter table app.email_reply_forwards add constraint email_reply_forwards_contact_fk
      foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete cascade not valid;
  end if;
end;
$$;
create index if not exists email_reply_forwards_lead_idx on app.email_reply_forwards (organization_id, lead_id);
create index if not exists email_reply_forwards_contact_idx on app.email_reply_forwards (organization_id, contact_id);
create index if not exists email_reply_forwards_job_idx on app.email_reply_forwards (job_id) where emptied_at is null;

-- ----------------------------------------------------------------------------
-- (807) ב: may a reply still be forwarded: the business exists and is not cancelled (read-only, suspended and a pending
-- ADM-03 deletion forward; app.org_writable answers the stored path)
-- ----------------------------------------------------------------------------
create or replace function app.email_reply_forward_open(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.organizations o
                  where o.id = p_org and o.deleted_at is null and o.status <> 'cancelled')
$$;
revoke all on function app.email_reply_forward_open(uuid) from public, anon, authenticated, service_role;

-- the owners and admins a reply falls back to (806): at most this many
create or replace function app.email_reply_forward_admins_max() returns integer
language sql immutable
set search_path = ''
as $$ select 5 $$;
revoke all on function app.email_reply_forward_admins_max() from public, anon, authenticated, service_role;

-- emptying a forward row's text and address (never the row)
create or replace function app.email_reply_forward_empty(p_forward uuid) returns void
language sql volatile security definer
set search_path = ''
as $$
  update app.email_reply_forwards f
     set subject = null, body = null, reply_address = null, emptied_at = coalesce(f.emptied_at, now())
   where f.id = p_forward
$$;
revoke all on function app.email_reply_forward_empty(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Picking the people and queueing their forwards. p_message: the stored inbound message (null when (807) stores nothing;
-- then p_lead / p_contact name the record and p_subject / p_body are kept on the rows). Never raises but for 40P01, 40001
-- and 55P03. Answers queued | no_target | unavailable | capped | exists | failed.
-- ----------------------------------------------------------------------------
create or replace function app.email_reply_forward_send(p_org uuid, p_message uuid, p_job uuid, p_token_sha256 text,
                                                         p_lead uuid, p_contact uuid, p_subject text, p_body text,
                                                         p_verified boolean, p_reply_to text) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_lead uuid;
  v_contact uuid;
  v_token record;
  v_users uuid[] := '{}';
  v_owner uuid;
  v_admin record;
  v_extra integer := 0;
  v_user uuid;
  v_job uuid;
  v_forward uuid;
  v_since timestamptz;
  v_limits record;
  v_queued integer := 0;
  v_capped integer := 0;
  v_reply uuid := coalesce(p_message, gen_random_uuid());
  v_replies integer;
  v_state text;
begin
  begin
    if p_message is not null then
      if exists (select 1 from app.email_reply_forwards f where f.message_id = p_message) then
        return 'exists';
      end if;
      select em.lead_id, em.contact_id into v_lead, v_contact from public.email_messages em
       where em.organization_id = p_org and em.message_id = p_message and em.direction = 'inbound';
    else
      v_lead := case when p_contact is null then p_lead end;
      v_contact := p_contact;
    end if;
    if v_lead is null and v_contact is null then
      perform app.email_reply_forward_note(p_org, 'no_target');
      return 'no_target';
    end if;
    -- the person of the very token the customer answered
    select t.forward_user_id, t.deal_id into v_token from app.email_reply_tokens t
     where t.token_sha256 = p_token_sha256 and t.organization_id = p_org and t.job_id = p_job;
    if v_token.forward_user_id is not null
       and app.email_forward_reads(p_org, v_token.forward_user_id, v_lead, v_contact, false) then
      v_users := array[v_token.forward_user_id];
    else
      -- else the owner of the email's live deal, else the record's owner: an active non-viewer member who reads the record
      if v_token.deal_id is not null then
        select d.owner_id into v_owner from public.deals d
         where d.organization_id = p_org and d.id = v_token.deal_id and d.deleted_at is null;
      end if;
      if v_owner is null then
        if v_contact is not null then
          select c.owner_id into v_owner from public.contacts c where c.organization_id = p_org and c.id = v_contact;
        else
          select l.owner_id into v_owner from public.leads l where l.organization_id = p_org and l.id = v_lead;
        end if;
      end if;
      if v_owner is not null and app.email_forward_reads(p_org, v_owner, v_lead, v_contact, true) then
        v_users := array[v_owner];
      else
        -- (806) א: nobody responsible reads it: the active owners and admins who read it, oldest membership first, at most 5
        for v_admin in
          select m.user_id from public.memberships m
           where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin')
           order by m.created_at, m.user_id
        loop
          continue when not app.email_forward_reads(p_org, v_admin.user_id, v_lead, v_contact, true);
          if cardinality(v_users) < app.email_reply_forward_admins_max() then
            v_users := v_users || v_admin.user_id;
          else
            v_extra := v_extra + 1;
          end if;
        end loop;
      end if;
    end if;
    if cardinality(v_users) = 0 then
      perform app.email_reply_forward_note(p_org, 'no_target');
      return 'no_target';
    end if;
    if not exists (select 1 from app.job_kind_seen s
                    where s.kind = 'email.forward' and s.last_claimed_at > now() - interval '1 day') then
      perform app.email_reply_forward_note(p_org, 'unavailable');
      return 'unavailable';
    end if;
    for v_i in 1 .. v_extra loop
      perform app.email_reply_forward_note(p_org, 'capped');
    end loop;
    v_capped := v_extra;
    v_since := (date_trunc('day', now() at time zone app.intake_zone((select o.timezone from public.organizations o where o.id = p_org)))
                at time zone app.intake_zone((select o.timezone from public.organizations o where o.id = p_org)));
    select * into v_limits from app.email_reply_forward_limits();
    -- delta review: at most per_email (10) distinct REPLIES to one sent email are forwarded a business day, under one lock
    -- per business and sent email; the people one reply reaches count once, so the (806) fallback never spends it
    perform pg_advisory_xact_lock(hashtextextended('email_reply_forward_source:' || p_org::text || ':'
                                                   || coalesce(p_job::text, ''), 0));
    select count(distinct coalesce(f.reply_id, f.message_id)) into v_replies
      from app.email_reply_forwards f
     where f.organization_id = p_org and f.source_job_id = p_job and f.created_at >= v_since;
    if v_replies >= v_limits.per_email then
      foreach v_user in array v_users loop
        perform app.email_reply_forward_note(p_org, 'capped');
      end loop;
      return 'capped';
    end if;
    foreach v_user in array v_users loop
      -- the person's cap, judged under one lock per business and person (the business day in the business's zone)
      perform pg_advisory_xact_lock(hashtextextended('email_reply_forward:' || p_org::text || ':' || v_user::text, 0));
      if (select count(*) from app.email_reply_forwards f
              where f.organization_id = p_org and f.user_id = v_user and f.created_at >= v_since) >= v_limits.per_person then
        perform app.email_reply_forward_note(p_org, 'capped');
        v_capped := v_capped + 1;
        continue;
      end if;
      v_forward := gen_random_uuid();
      v_job := app.enqueue_job(p_org, 'email.forward', jsonb_build_object('forward_id', v_forward, 'user_id', v_user), null);
      insert into app.email_reply_forwards (id, message_id, reply_id, organization_id, user_id, job_id, source_job_id, lead_id,
                                            contact_id, subject, body, sender_verified, reply_address)
      values (v_forward, p_message, v_reply, p_org, v_user, v_job, p_job,
              case when p_message is null then v_lead end, case when p_message is null then v_contact end,
              case when p_message is null then left(p_subject, 255) end,
              case when p_message is null then left(p_body, 20000) end,
              coalesce(p_verified, false), left(lower(btrim(p_reply_to)), 254));
      v_queued := v_queued + 1;
    end loop;
    return case when v_queued > 0 then 'queued' else 'capped' end;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'email reply not forwarded (%): %', p_org, v_state;
  end;
  perform app.email_reply_forward_note(p_org, 'failed');
  return 'failed';
end;
$$;
revoke all on function app.email_reply_forward_send(uuid, uuid, uuid, text, uuid, uuid, text, text, boolean, text)
  from public, anon, authenticated, service_role;

-- 021548's entry point, now a thin wrapper (no caller since this migration)
create or replace function app.email_reply_forward_queue(p_org uuid, p_message uuid, p_job uuid, p_token_sha256 text) returns text
language sql volatile security definer
set search_path = ''
as $$ select app.email_reply_forward_send(p_org, p_message, p_job, p_token_sha256, null, null, null, null, null, null) $$;
revoke all on function app.email_reply_forward_queue(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The payload: 021548's body, the email.forward branch also takes {forward_id, user_id}
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.job_payload_ok(p_kind text, p_payload jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case
    when p_payload is null or jsonb_typeof(p_payload) <> 'object' then false
    when p_kind = 'message.send' then
      coalesce(
        (select bool_and(k in ('channel', 'lead_id', 'contact_id', 'event_at', 'message_type', 'template_id', 'punch_card_id',
                               'meeting_id', 'deal_id', 'file_ids', 'library_file_ids',
                               'reply_to_user_id', 'sent_by_user_id', 'automation_id', 'pressed_by_user_id',
                               'sender_check_id', 'signature_document_id', 'form_submission_id',
                               'collection_document_id', 'review_request_id', 'quote_id', 'document_id',
                               'recurring_charge_id'))
           from jsonb_object_keys(p_payload) k), false)
      and jsonb_typeof(p_payload -> 'channel') = 'string'
      and (p_payload ->> 'channel') in ('email', 'sms', 'whatsapp')
      -- SMS-01b (owner (211) א): the code that verifies the business's sender number goes to the business's own phone, named by
      -- its check row (public.sms_sender_verify_start), never to a lead or a contact: sms, verification_code, nothing a record carries
      and (case when p_payload ? 'sender_check_id' then
             not (p_payload ? 'lead_id') and not (p_payload ? 'contact_id')
             and jsonb_typeof(p_payload -> 'sender_check_id') = 'string'
             and (p_payload ->> 'sender_check_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             and (p_payload ->> 'channel') = 'sms' and (p_payload ->> 'message_type') is not distinct from 'verification_code'
             and not (p_payload ?| array['template_id', 'punch_card_id', 'meeting_id', 'deal_id', 'event_at', 'sent_by_user_id',
                                         'automation_id', 'pressed_by_user_id', 'signature_document_id',
                                         'collection_document_id'])
           else
             -- review (7): on sms a verification code is only a sender check's
             ((p_payload ->> 'channel') <> 'sms' or (p_payload ->> 'message_type') is distinct from 'verification_code')
             and ((p_payload ? 'lead_id') <> (p_payload ? 'contact_id'))
             and jsonb_typeof(coalesce(p_payload -> 'lead_id', p_payload -> 'contact_id')) = 'string'
             and coalesce(p_payload ->> 'lead_id', p_payload ->> 'contact_id')
                 ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           end)
      -- CNS-07: the message's type, from the closed list (enqueue_job requires it; a job queued before 021147 has none and is
      -- judged as marketing)
      and (not (p_payload ? 'message_type')
           or (jsonb_typeof(p_payload -> 'message_type') = 'string'
               and (p_payload ->> 'message_type') = any (app.message_types())))
      -- MSG-02 (103): the template the message is made from, so a refusal names it
      and (not (p_payload ? 'template_id')
           or (jsonb_typeof(p_payload -> 'template_id') = 'string'
               and (p_payload ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- PKG-03: the punch card a punch_card_notice is about (the sender fills its name, entries and date)
      and (not (p_payload ? 'punch_card_id')
           or (jsonb_typeof(p_payload -> 'punch_card_id') = 'string'
               and (p_payload ->> 'punch_card_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- CAL-12: the meeting a meeting_reminder is about (the sender re-reads it and fills its date, time and location)
      and (not (p_payload ? 'meeting_id')
           or (jsonb_typeof(p_payload -> 'meeting_id') = 'string'
               and (p_payload ->> 'meeting_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- SGN-03 (owner (249) א): the document for signature a requested_document reminder is about (the sender re-reads it)
      and (not (p_payload ? 'signature_document_id')
           or (jsonb_typeof(p_payload -> 'signature_document_id') = 'string'
               and (p_payload ->> 'signature_document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'))
      -- COL-07: the debt document a collection reminder to the customer is about (the sender re-reads it); collection only,
      -- on a contact, by SMS or email
      and (not (p_payload ? 'collection_document_id')
           or (jsonb_typeof(p_payload -> 'collection_document_id') = 'string'
               and (p_payload ->> 'collection_document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'collection'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')))
      -- SPD-04 (owner (80) א): the form submission an instant reply answers (the sender re-reads the address typed there)
      and (not (p_payload ? 'form_submission_id')
           or (jsonb_typeof(p_payload -> 'form_submission_id') = 'string'
               and (p_payload ->> 'form_submission_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'instant_reply'
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id'])))
      -- RET-02: the review request a message is (the sender re-reads it and the business's settings); review_request only, on a
      -- contact or (owner (309) ב) a lead, by SMS or email, with no files, reply-to person, sender or rule
      and (not (p_payload ? 'review_request_id')
           or (jsonb_typeof(p_payload -> 'review_request_id') = 'string'
               and (p_payload ->> 'review_request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'review_request'
               and (p_payload ? 'contact_id' or p_payload ? 'lead_id')
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id'])))
      -- QUO-18: the quote a requested_document is (the sender re-reads it and mints its link); to a contact, by email or SMS,
      -- with no files, rule, button, sender check or other subject
      and (not (p_payload ? 'quote_id')
           or (jsonb_typeof(p_payload -> 'quote_id') = 'string'
               and (p_payload ->> 'quote_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'automation_id', 'pressed_by_user_id',
                                           'sender_check_id', 'signature_document_id', 'collection_document_id',
                                           'form_submission_id', 'review_request_id', 'punch_card_id', 'meeting_id'])))
      -- DOC-15 part 3: the accounting document a requested_document is (the email composer re-reads it and mints its link);
      -- to a contact, by email (or, automatically, by SMS: owner (453) ב), with no files, rule, button, deal, event time,
      -- sender check or other subject
      and (not (p_payload ? 'document_id')
           or (jsonb_typeof(p_payload -> 'document_id') = 'string'
               and (p_payload ->> 'document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'
               and p_payload ? 'contact_id'
               -- owner (453) ב: by email, or by SMS (automatic only: no person sends a document's SMS)
               and ((p_payload ->> 'channel') = 'email'
                    or ((p_payload ->> 'channel') = 'sms' and not (p_payload ? 'reply_to_user_id')))
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'automation_id', 'pressed_by_user_id',
                                           'sent_by_user_id', 'sender_check_id', 'signature_document_id', 'collection_document_id',
                                           'form_submission_id', 'review_request_id', 'punch_card_id', 'meeting_id', 'quote_id',
                                           'event_at'])))
      -- SUB-08, owner (789) ב: the failed automatic charge a card-update notice to the customer is about (the sender re-reads it
      -- and fills the provider's stored page); collection only, to a contact, by email or SMS, with no files, rule, button, deal,
      -- sender check or other subject
      and (not (p_payload ? 'recurring_charge_id')
           or (jsonb_typeof(p_payload -> 'recurring_charge_id') = 'string'
               and (p_payload ->> 'recurring_charge_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'collection'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id', 'signature_document_id',
                                           'collection_document_id', 'form_submission_id', 'review_request_id', 'punch_card_id',
                                           'meeting_id', 'quote_id', 'document_id'])))
      and (not (p_payload ? 'event_at')
           or (jsonb_typeof(p_payload -> 'event_at') = 'string'
               and (p_payload ->> 'event_at')
                   ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$'))
      -- EML-02: an email from a record's card: the deal it was sent from (with the deal's contact as the record), the record
      -- files attached and the person who sent it (the reply-to address), ids only and email only
      -- SMS-02: deal_id also on an SMS from a deal's card or a deal rule
      and (not (p_payload ? 'deal_id')
           or (jsonb_typeof(p_payload -> 'deal_id') = 'string'
               and (p_payload ->> 'deal_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and p_payload ? 'contact_id'))
      and (not (p_payload ? 'reply_to_user_id')
           or (jsonb_typeof(p_payload -> 'reply_to_user_id') = 'string'
               and (p_payload ->> 'reply_to_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and (not (p_payload ? 'file_ids')
           or (jsonb_typeof(p_payload -> 'file_ids') = 'array'
               and jsonb_array_length(p_payload -> 'file_ids') between 1 and 5
               and coalesce((select bool_and(jsonb_typeof(f) = 'string'
                                             and (f #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                               from jsonb_array_elements(p_payload -> 'file_ids') f), false)
               and (select count(distinct f #>> '{}') from jsonb_array_elements(p_payload -> 'file_ids') f)
                   = jsonb_array_length(p_payload -> 'file_ids')))
      and (not (p_payload ? 'library_file_ids')
           or (jsonb_typeof(p_payload -> 'library_file_ids') = 'array'
               and jsonb_array_length(p_payload -> 'library_file_ids') between 1 and 5
               and coalesce((select bool_and(jsonb_typeof(f) = 'string'
                                             and (f #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                               from jsonb_array_elements(p_payload -> 'library_file_ids') f), false)
               and (select count(distinct f #>> '{}') from jsonb_array_elements(p_payload -> 'library_file_ids') f)
                   = jsonb_array_length(p_payload -> 'library_file_ids')))
      -- the two kinds together: at most 5 files on one email
      and (case when jsonb_typeof(p_payload -> 'file_ids') = 'array' then jsonb_array_length(p_payload -> 'file_ids') else 0 end
           + case when jsonb_typeof(p_payload -> 'library_file_ids') = 'array' then jsonb_array_length(p_payload -> 'library_file_ids') else 0 end) <= 5
      and ((not (p_payload ? 'file_ids') and not (p_payload ? 'library_file_ids') and not (p_payload ? 'reply_to_user_id'))
           or (p_payload ->> 'channel') = 'email')
      -- WA-03 outbound: a person's WhatsApp from a deal's card names the deal too
      and (not (p_payload ? 'deal_id') or (p_payload ->> 'channel') in ('email', 'sms', 'whatsapp'))
      -- SMS-02: the person who sent an SMS from a card, or the rule that queued it; sms only, never both
      and (not (p_payload ? 'sent_by_user_id')
           or (jsonb_typeof(p_payload -> 'sent_by_user_id') = 'string'
               and (p_payload ->> 'sent_by_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and (not (p_payload ? 'automation_id')
           or (jsonb_typeof(p_payload -> 'automation_id') = 'string'
               and (p_payload ->> 'automation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and not ((p_payload ? 'sent_by_user_id') and (p_payload ? 'automation_id'))
      -- review (7): the person who pressed a button rule's SMS (counted in their hourly cap); only with automation_id
      and (not (p_payload ? 'pressed_by_user_id')
           or ((p_payload ? 'automation_id') and jsonb_typeof(p_payload -> 'pressed_by_user_id') = 'string'
               and (p_payload ->> 'pressed_by_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- AUT-08: sent_by_user_id stays sms only; automation_id (and so pressed_by_user_id) on sms and email
      -- WA-03 outbound (owner (761) א): sent_by_user_id also names the person who sent a WhatsApp from a card
      and (not (p_payload ? 'sent_by_user_id') or (p_payload ->> 'channel') in ('sms', 'whatsapp'))
      and (not (p_payload ? 'automation_id') or (p_payload ->> 'channel') in ('sms', 'email'))
      -- AUT-08: an automation's email has no reply-to person and no attachments
      and not ((p_payload ? 'automation_id') and (p_payload ?| array['reply_to_user_id', 'file_ids', 'library_file_ids']))
    -- IMP-04 (owner (155) א): the order and the person who made it, nothing else
    -- (never null: a missing key is false, not unknown, so the check constraint and enqueue_job refuse it)
    when p_kind in ('import.run', 'export.run') then
      coalesce(
        coalesce((select bool_and(k in ('request_id', 'user_id')) from jsonb_object_keys(p_payload) k), false)
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- USR-11 / WAB-03 (owner (267) א): the person, the business, the kind of summary and the business day, nothing else
    when p_kind = 'digest.send' then
      coalesce(
        coalesce((select bool_and(k in ('user_id', 'organization_id', 'digest_kind', 'day')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 4
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'organization_id') = 'string'
        and jsonb_typeof(p_payload -> 'digest_kind') = 'string'
        and jsonb_typeof(p_payload -> 'day') = 'string'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'organization_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'digest_kind') in ('manager', 'personal')
        and (p_payload ->> 'day') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',
        false)
    -- RPT-03 (owner (386) א): the schedule, the recipient and the business day, nothing else
    when p_kind = 'report.send' then
      coalesce(
        coalesce((select bool_and(k in ('schedule_id', 'user_id', 'day')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'schedule_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'day') = 'string'
        and (p_payload ->> 'schedule_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'day') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',
        false)
    -- USR-09 (owner (387) א): the invitation and the person who asked to send it, nothing else (never the token)
    when p_kind = 'invite.send' then
      coalesce(
        coalesce((select bool_and(k in ('invitation_id', 'requested_by')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 2
        and jsonb_typeof(p_payload -> 'invitation_id') = 'string'
        and jsonb_typeof(p_payload -> 'requested_by') = 'string'
        and (p_payload ->> 'invitation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'requested_by') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- DOC-07 (owner (398) א): the issue request's id, nothing else (the request itself stays in its own table)
    when p_kind = 'invoice.issue' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LNK-02 (owner (394) א): the payment link's id, nothing else (the link itself stays in its own table)
    when p_kind = 'payment_link.create' then
      coalesce(
        coalesce((select bool_and(k = 'link_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'link_id') = 'string'
        and (p_payload ->> 'link_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LNK-07 (owner (394) א): the refund request's id, nothing else (the request stays in its own table)
    when p_kind = 'payment_link.refund' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- WEB-05 (owner (418) ב): the business, its owner and which service email, nothing else (never an address or a text)
    when p_kind = 'signup.send' then
      coalesce(
        coalesce((select bool_and(k in ('organization_id', 'user_id', 'kind')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'organization_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'kind') = 'string'
        and (p_payload ->> 'organization_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'kind') in ('welcome', 'trial_ending'),
        false)
    -- BIL-04 (owner (419) א, (461) ב): one billing request (a charge, then its invoice), nothing else
    when p_kind = 'billing.charge' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- DOC-11 / DOC-12 (owner (270) (2) א): one pull of the provider's documents (its row id)
    when p_kind in ('documents.pull', 'documents.import') then
      coalesce(
        coalesce((select bool_and(k = 'pull_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'pull_id') = 'string'
        and (p_payload ->> 'pull_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LND-13 (owner (491) א): one row of the landing page's notify-me list (its id), nothing else (never the address)
    when p_kind = 'waitlist.send' then
      coalesce(
        coalesce((select bool_and(k = 'waitlist_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'waitlist_id') = 'string'
        and (p_payload ->> 'waitlist_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- BIL-09 (owner (511) א): the failed billing request, the owner it goes to and which text, nothing else
    when p_kind = 'billing.notice' then
      coalesce(
        coalesce((select bool_and(k in ('request_id', 'user_id', 'kind')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'kind') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'kind') in ('charge_failed', 'renewal_failed', 'renewal_final'),
        false)
    -- FLD-12 (owner (542) ב): the record type to refresh, nothing else (the business is the job's own)
    when p_kind = 'computed.refresh' then
      coalesce(
        coalesce((select bool_and(k = 'object_type') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'object_type') = 'string'
        and (p_payload ->> 'object_type') in ('lead', 'contact', 'company', 'deal'),
        false)
    -- FLD-12 (owner (540) ב): the numbering run's id, nothing else (the run itself stays in its own table)
    when p_kind = 'computed.number' then
      coalesce(
        coalesce((select bool_and(k = 'numbering_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'numbering_id') = 'string'
        and (p_payload ->> 'numbering_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- API-04 (owner (636) א): one delivery of an outgoing webhook (its row id), nothing else (never the URL or the body)
    when p_kind = 'webhook.deliver' then
      coalesce(
        coalesce((select bool_and(k = 'delivery_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'delivery_id') = 'string'
        and (p_payload ->> 'delivery_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- AUT-14 (owner (707) א): the rule, the run, the step (md5 of its JSON), the record type and the record, nothing else
    when p_kind = 'ai.step' then
      coalesce(
        coalesce((select bool_and(k in ('automation_id', 'run_id', 'step_key', 'entity_type', 'record_id'))
                    from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 5
        and jsonb_typeof(p_payload -> 'automation_id') = 'string'
        and jsonb_typeof(p_payload -> 'run_id') = 'string'
        and jsonb_typeof(p_payload -> 'step_key') = 'string'
        and jsonb_typeof(p_payload -> 'entity_type') = 'string'
        and jsonb_typeof(p_payload -> 'record_id') = 'string'
        and (p_payload ->> 'automation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'run_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'step_key') ~ '^[0-9a-f]{32}$'
        and (p_payload ->> 'entity_type') in ('lead', 'contact', 'deal')
        and (p_payload ->> 'record_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- WA-05 (owner (769) א): one inbound media item to download (its media row's id), nothing else
    when p_kind = 'whatsapp.media' then
      coalesce(
        coalesce((select bool_and(k = 'media_row_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'media_row_id') = 'string'
        and (p_payload ->> 'media_row_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- ADS-02 .. ADS-05 (owner (781) א): one conversion event to an ad platform (its row id), nothing else
    when p_kind = 'ads.event' then
      coalesce(
        coalesce((select bool_and(k = 'event_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'event_id') = 'string'
        and (p_payload ->> 'event_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- ADS-04 (owner (781) א): one day's spend pull of an ad account (its pull row id), nothing else
    when p_kind = 'ads.spend' then
      coalesce(
        coalesce((select bool_and(k = 'pull_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'pull_id') = 'string'
        and (p_payload ->> 'pull_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- SUB-06 / SUB-07 (owner (780) א): one automatic charge of a recurring billing cycle (its charge row's id), or one hosted
    -- card page a person asked for (its setup request's id); exactly one of the two, nothing else
    when p_kind = 'recurring.charge' then
      coalesce(
        (select count(*) from jsonb_object_keys(p_payload)) = 1
        and ((jsonb_typeof(p_payload -> 'charge_id') = 'string'
              and (p_payload ->> 'charge_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
             or (jsonb_typeof(p_payload -> 'setup_id') = 'string'
                 and (p_payload ->> 'setup_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')),
        false)
    -- owner (783) א: a customer's stored reply (its public.messages id) and the person it is forwarded to, nothing else;
    -- owners (806) א, (807) ב: or the forward row's id and the person, exactly one of the two ids
    when p_kind = 'email.forward' then
      coalesce(
        (select count(*) from jsonb_object_keys(p_payload)) = 2
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and ((jsonb_typeof(p_payload -> 'message_id') = 'string'
              and (p_payload ->> 'message_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
             or (jsonb_typeof(p_payload -> 'forward_id') = 'string'
                 and (p_payload ->> 'forward_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')),
        false)
    else false
  end
$function$;
revoke all on function app.job_payload_ok(text, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The worker's composer for email.forward (service_role, the live lease only). Answers {to, business_name, record_kind,
-- record_id, record_name, subject, text, sender_verified, stored, reply_to, bcc_local_part} or {refused: stale | invalid |
-- business_closed | gone | record_gone | person_gone | no_address}; every refusal but stale is final (nothing sent) and empties
-- the forward row's text.
-- ----------------------------------------------------------------------------
create or replace function public.email_forward_compose(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_org public.organizations;
  v_user uuid;
  v_fwd app.email_reply_forwards;
  v_em public.email_messages;
  v_lead uuid;
  v_contact uuid;
  v_subject text;
  v_text text;
  v_verified boolean;
  v_name text;
  v_record_name text;
  v_to text;
  v_reply text;
  v_bcc text;
  v_code text;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'email.forward' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('email.forward', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  v_user := (v_job.payload ->> 'user_id')::uuid;
  -- the forward this job was queued for: by its id, or (a job queued under 021548) by the stored message
  if v_job.payload ? 'forward_id' then
    select * into v_fwd from app.email_reply_forwards f
     where f.id = (v_job.payload ->> 'forward_id')::uuid and f.organization_id = v_job.organization_id
       and f.job_id = v_job.id and f.user_id = v_user
     for update;
  else
    select * into v_fwd from app.email_reply_forwards f
     where f.message_id = (v_job.payload ->> 'message_id')::uuid and f.organization_id = v_job.organization_id
       and f.job_id = v_job.id and f.user_id = v_user
     for update;
  end if;
  if v_fwd.id is null then
    return jsonb_build_object('refused', 'gone');
  end if;

  select * into v_org from public.organizations o where o.id = v_job.organization_id;
  -- (807) ב: a business that cannot write still gets its forwards while it exists and is not cancelled
  if v_org.id is null or not app.email_reply_forward_open(v_org.id) then
    v_code := 'business_closed';
  elsif v_fwd.message_id is not null then
    -- the stored inbound reply (it moves with conversions and merges)
    select * into v_em from public.email_messages em
     where em.organization_id = v_org.id and em.message_id = v_fwd.message_id and em.direction = 'inbound';
    if v_em.id is null then
      v_code := 'gone';
    else
      v_lead := v_em.lead_id;
      v_contact := v_em.contact_id;
      v_subject := v_em.subject;
      v_text := v_em.body;
      v_verified := v_em.sender_verified;
    end if;
  elsif v_fwd.emptied_at is not null then
    v_code := 'gone';
  else
    v_lead := v_fwd.lead_id;
    v_contact := v_fwd.contact_id;
    v_subject := v_fwd.subject;
    v_text := v_fwd.body;
    v_verified := coalesce(v_fwd.sender_verified, false);
  end if;
  if v_code is null then
    if v_contact is not null then
      select c.full_name into v_record_name from public.contacts c
       where c.organization_id = v_org.id and c.id = v_contact and c.deleted_at is null;
    else
      select l.full_name into v_record_name from public.leads l
       where l.organization_id = v_org.id and l.id = v_lead and l.deleted_at is null;
    end if;
    if not found or num_nonnulls(v_lead, v_contact) <> 1 then
      v_code := 'record_gone';
    elsif not app.email_forward_reads(v_org.id, v_user, v_lead, v_contact, false) then
      v_code := 'person_gone';
    end if;
  end if;
  if v_code is null then
    select nullif(btrim(coalesce(u.email, '')), '') into v_to from auth.users u where u.id = v_user;
    if not coalesce(app.email_address_ok(v_to), false) then
      v_code := 'no_address';
    end if;
  end if;
  if v_code is not null then
    perform app.email_reply_forward_empty(v_fwd.id);
    return jsonb_build_object('refused', v_code);
  end if;
  update app.email_reply_forwards f set composed_at = now() where f.id = v_fwd.id;
  -- the invitation's rule (USR-09): a business name holding a link, an address or a scheme goes as the neutral word
  v_name := case
              when v_org.name is null or btrim(v_org.name) = '' or position('@' in v_org.name) > 0 or position('://' in v_org.name) > 0
                   or coalesce(app.message_external_link(v_org.name, null, null), true) then 'העסק'
              else v_org.name
            end;
  -- (808) ג: the customer's address as the Reply-To, only a plain one
  v_reply := case when coalesce(app.email_address_ok(v_fwd.reply_address), false) then v_fwd.reply_address end;
  -- the person's own bcc- address (public.email_bcc_address's rule: an active non-viewer member, the plan key); never made here
  if exists (select 1 from public.memberships m
              where m.organization_id = v_org.id and m.user_id = v_user and m.status = 'active' and m.role <> 'viewer')
     and coalesce(app.org_has_feature(v_org.id, 'email_inbound'), false) then
    select a.local_part into v_bcc from app.email_inbound_addresses a
     where a.organization_id = v_org.id and a.kind = 'bcc' and a.user_id = v_user and a.active;
  end if;
  return jsonb_build_object(
    'to', v_to,
    'business_name', v_name,
    'record_kind', case when v_contact is not null then 'contact' else 'lead' end,
    'record_id', coalesce(v_contact, v_lead),
    'record_name', left(btrim(regexp_replace(coalesce(v_record_name, ''), '[[:cntrl:]]+', ' ', 'g')), 120),
    'subject', v_subject,
    'text', coalesce(v_text, ''),
    'sender_verified', coalesce(v_verified, false),
    'stored', v_fwd.message_id is not null,
    'reply_to', v_reply,
    'bcc_local_part', v_bcc);
end;
$$;
revoke all on function public.email_forward_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.email_forward_compose(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- The upkeep: a forward whose job ended (done, dead, refused) or is gone loses its text and address (never the row)
-- ----------------------------------------------------------------------------
create or replace function app.email_reply_forwards_upkeep() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with ended as (
    select f.id from app.email_reply_forwards f
      left join app.jobs j on j.id = f.job_id
     where f.emptied_at is null
       and (j.id is null or j.status in ('done', 'dead', 'refused')
            -- older than 2 days with no live job
            or (f.created_at < now() - interval '2 days' and j.status not in ('queued', 'running', 'failed'))
            -- independent review: whatever the job's state, nothing waits longer than 7 days
            or f.created_at < now() - interval '7 days')
     order by f.created_at
     limit 5000
     for update of f skip locked
  )
  update app.email_reply_forwards f
     set subject = null, body = null, reply_address = null, emptied_at = now()
    from ended where f.id = ended.id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.email_reply_forwards_upkeep() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-email-forward-upkeep', '29 * * * *', 'select app.email_reply_forwards_upkeep();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Independent review: a reply to a business that cannot write that nobody got kept nothing at all: one more drop counter,
-- `forward_none` (021515's two functions, one more column each)
-- ----------------------------------------------------------------------------
alter table app.email_inbound_drop_days add column if not exists forward_none integer not null default 0;
create or replace function app.email_inbound_drop_note(p_org uuid, p_kind text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if p_org is null or p_kind not in ('not_taken', 'ignored', 'refused', 'failed', 'intake_closed', 'unverified',
                                          'forward_none') then
    return;
  end if;
  insert into app.email_inbound_drop_days as d (organization_id, day, not_taken, ignored, refused, failed, intake_closed, unverified,
                                               forward_none)
  values (p_org, (now() at time zone 'UTC')::date, (p_kind = 'not_taken')::int, (p_kind = 'ignored')::int,
          (p_kind = 'refused')::int, (p_kind = 'failed')::int, (p_kind = 'intake_closed')::int, (p_kind = 'unverified')::int,
          (p_kind = 'forward_none')::int)
  on conflict (organization_id, day) do update
    set not_taken = d.not_taken + excluded.not_taken, ignored = d.ignored + excluded.ignored,
        refused = d.refused + excluded.refused, failed = d.failed + excluded.failed,
        intake_closed = d.intake_closed + excluded.intake_closed, unverified = d.unverified + excluded.unverified,
        forward_none = d.forward_none + excluded.forward_none;
end;
$$;
revoke all on function app.email_inbound_drop_note(uuid, text) from public, anon, authenticated, service_role;

create or replace function app.flush_email_inbound_drops() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
  v_u integer;
begin
  with taken as (
    select d.organization_id, d.day from app.email_inbound_drop_days d
     where d.logged_at is null and d.day < (now() at time zone 'UTC')::date
     order by d.day, d.organization_id
     limit 5000
     for update skip locked
  ), marked as (
    update app.email_inbound_drop_days d set logged_at = now()
      from taken t
     where d.organization_id = t.organization_id and d.day = t.day
    returning d.organization_id, d.day, d.not_taken, d.ignored, d.refused, d.failed, d.intake_closed, d.unverified,
              d.forward_none
  ), logged as (
    insert into app.platform_log (actor_id, action, organization_id, details)
    select null, 'email_inbound.dropped', m.organization_id,
           jsonb_build_object('day', m.day, 'not_taken', m.not_taken, 'ignored', m.ignored, 'refused', m.refused,
                              'failed', m.failed, 'intake_closed', m.intake_closed, 'unverified', m.unverified,
                              'forward_none', m.forward_none,
                              'total', m.not_taken + m.ignored + m.refused + m.failed + m.intake_closed + m.unverified
                                       + m.forward_none)
      from marked m
    returning 1
  )
  select count(*) into v_n from logged;

  with taken as (
    select d.day from app.email_inbound_unknown_days d
     where d.logged_at is null and d.day < (now() at time zone 'UTC')::date
     order by d.day
     limit 400
     for update skip locked
  ), marked as (
    update app.email_inbound_unknown_days d set logged_at = now()
      from taken t
     where d.day = t.day
    returning d.day, d.n
  ), logged as (
    insert into app.platform_log (actor_id, action, organization_id, details)
    select null, 'email_inbound.unknown', null, jsonb_build_object('day', m.day, 'count', m.n)
      from marked m
    returning 1
  )
  select count(*) into v_u from logged;
  return v_n + v_u;
end;
$$;
revoke all on function app.flush_email_inbound_drops() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- public.email_inbound: 021550's body; (807) ב a reply to a business that cannot write is forwarded without being stored,
-- and the forward goes through app.email_reply_forward_send with the customer's address
-- ----------------------------------------------------------------------------
create or replace function public.email_inbound(p_provider text, p_local_part text, p_email jsonb, p_sender_aligned boolean)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_local text := lower(btrim(coalesce(p_local_part, '')));
  v_aligned boolean := coalesce(p_sender_aligned, false);
  v_provider text;
  v_route record;
  v_id text;
  v_from text;
  v_from_name text;
  v_reply text;
  v_reply_name text;
  v_sender text;
  v_name text;
  v_subject text;
  v_text text;
  v_at timestamptz;
  v_attachments integer;
  v_addresses text[];
  v_token text;
  v_result jsonb;
  v_lead uuid;
  v_contact uuid;
  v_message uuid;
  v_user_email text;
  v_rec record;
  v_entries integer := 0;
  v_n integer;
  v_state text;
  v_hint text;
  v_status text;
  -- the attachments (021550): the first BCC entry, and the uploads the webhook is handed
  v_activity uuid;
  v_first_activity uuid;
  v_uploads jsonb := '[]'::jsonb;
  -- owner (807) ב: a reply to a business that cannot write (read-only, suspended, waiting for deletion) is forwarded only
  v_unstored boolean := false;
  v_forwarded text;
begin
  if p_provider is null or p_provider !~ '^[a-z0-9_-]{1,30}$' then
    return jsonb_build_object('status', 'refused', 'reason', 'provider');
  end if;
  v_provider := p_provider || '_inbound';
  if jsonb_typeof(p_email) is distinct from 'object' then
    return jsonb_build_object('status', 'refused', 'reason', 'input');
  end if;
  v_id := btrim(coalesce(p_email ->> 'id', ''));
  if v_id !~ '^[!-~]{1,200}$' then
    return jsonb_build_object('status', 'refused', 'reason', 'input');
  end if;
  -- the limits are taken before this call by public.email_inbound_rate_take, in its own short transaction

  select * into v_route from app.email_inbound_route(v_local) limit 1;
  if v_route.organization_id is null or not v_route.active then
    -- one counter for the whole platform (counts only)
    perform app.email_inbound_unknown_note();
    return jsonb_build_object('status', 'unknown_address');
  end if;

  -- CAP-14's switch: while it is off a leads- address takes nothing (counted)
  if v_route.kind = 'intake' and not app.email_lead_intake_on() then
    perform app.email_inbound_drop_note(v_route.organization_id, 'intake_closed');
    return jsonb_build_object('status', 'intake_closed');
  end if;

  -- owner (807) ב: a reply (reply+) to a business that still exists, is not cancelled and cannot write is NOT stored on the
  -- record (no messages row) but IS forwarded to the person; BCC and leads- mail there stay refused (not stored)
  v_unstored := v_route.kind = 'reply' and app.org_has_feature(v_route.organization_id, 'email_inbound')
                and not app.org_writable(v_route.organization_id) and app.email_reply_forward_open(v_route.organization_id);
  -- the plan key and the business's state
  if not v_unstored and (not app.org_has_feature(v_route.organization_id, 'email_inbound')
     or (v_route.kind = 'intake' and not app.org_takes_leads(v_route.organization_id))
     or (v_route.kind <> 'intake' and not app.org_writable(v_route.organization_id))) then
    perform app.email_inbound_drop_note(v_route.organization_id, 'not_taken');
    return jsonb_build_object('status', 'not_taken');
  end if;

  -- EML-03: a BCC entry is written as the person, so its From must be proven (a From header alone is forgeable)
  if v_route.kind = 'bcc' and not v_aligned then
    perform app.email_inbound_drop_note(v_route.organization_id, 'unverified');
    return jsonb_build_object('status', 'unverified_sender');
  end if;

  v_from := app.email_inbound_address(p_email #> '{from,address}');
  v_from_name := app.email_inbound_line(p_email #> '{from,name}', 200);
  v_reply := app.email_inbound_address(p_email #> '{reply_to,address}');
  v_reply_name := app.email_inbound_line(p_email #> '{reply_to,name}', 200);
  v_subject := app.email_inbound_line(p_email -> 'subject', 255);
  v_text := app.email_inbound_text(p_email -> 'text', 20000);
  v_attachments := case when jsonb_typeof(p_email -> 'attachments') = 'number'
                        then least(1000::numeric, greatest(0::numeric, floor((p_email ->> 'attachments')::numeric)))::integer
                        else 0 end;
  v_at := app.email_inbound_time(p_email ->> 'date');

  begin
    -- once per business, provider, message and address (inside the block: a failed attempt can be tried again)
    insert into app.email_inbound_seen (organization_id, provider, provider_message_id, local_part)
    values (v_route.organization_id, v_provider, v_id, v_local)
    on conflict do nothing;
    get diagnostics v_n = row_count;
    if v_n = 0 then
      return jsonb_build_object('status', 'duplicate');
    end if;

    if v_route.kind = 'intake' then
      -- CAP-14: the sender is the Reply-To address when present (a forwarded inquiry), else From
      v_sender := coalesce(v_reply, v_from);
      v_name := case when v_reply is not null then v_reply_name else v_from_name end;
      if v_sender is null then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      -- the sender counts as proven only when it IS the aligned From address: no Reply-To, or a Reply-To equal to From
      -- (alignment proves the From domain, never a Reply-To); otherwise unaligned for the attach decision and the record
      v_aligned := v_aligned and v_from is not null and (v_reply is null or v_reply = v_from);
      v_token := app.email_intake_form(v_route.organization_id);
      if v_aligned then
        v_result := public.intake_submit(v_token, 'email',
                      jsonb_strip_nulls(jsonb_build_object(
                        'full_name', v_name,
                        'email', v_sender,
                        'message', nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''))),
                      null, 'email-inbound', false);
      else
        -- an unproven sender never attaches anything to an EXISTING lead or contact. Intake runs once with the text; when
        -- it answers 'duplicate' (its repeat path matched a record) that attempt is undone and intake runs again with no
        -- message, so the existing record gets only a bare inquiry entry and no text of the sender's
        begin
          v_result := public.intake_submit(v_token, 'email',
                        jsonb_strip_nulls(jsonb_build_object(
                          'full_name', v_name,
                          'email', v_sender,
                          'message', nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''))),
                        null, 'email-inbound', false);
          if v_result ->> 'status' = 'duplicate' then
            raise exception 'email intake again' using errcode = 'P0001', hint = 'email:bare_inquiry';
          end if;
        exception when others then
          get stacked diagnostics v_hint = pg_exception_hint;
          if v_hint is distinct from 'email:bare_inquiry' then
            raise;
          end if;
          v_result := public.intake_submit(v_token, 'email',
                        jsonb_strip_nulls(jsonb_build_object('full_name', v_name, 'email', v_sender)),
                        null, 'email-inbound', false);
          return jsonb_build_object('status', 'stored');
        end;
      end if;
      if v_result ->> 'contact_id' ~ '^[0-9a-f-]{36}$' then
        v_contact := (v_result ->> 'contact_id')::uuid;
      elsif v_result ->> 'lead_id' ~ '^[0-9a-f-]{36}$' then
        v_lead := (v_result ->> 'lead_id')::uuid;
      else
        raise exception 'email entry not stored' using errcode = 'P0001', hint = 'email:failed';
      end if;
      -- a record in the bin that intake answered gets nothing
      if (v_contact is not null and exists (select 1 from public.contacts c where c.organization_id = v_route.organization_id
                                               and c.id = v_contact and c.deleted_at is not null))
         or (v_contact is null and exists (select 1 from public.leads l where l.organization_id = v_route.organization_id
                                              and l.id = v_lead and l.deleted_at is not null)) then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
    elsif v_route.kind = 'reply' then
      -- EML-04: the record of the sent email's message row (it moves with conversions and merges)
      select m.lead_id, m.contact_id into v_lead, v_contact from public.messages m
       where m.organization_id = v_route.organization_id and m.job_id = v_route.job_id
         and m.channel = 'email' and m.direction = 'outbound';
      if v_lead is null and v_contact is null then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      if (v_contact is not null and not exists (select 1 from public.contacts c where c.organization_id = v_route.organization_id
                                                  and c.id = v_contact and c.deleted_at is null))
         or (v_lead is not null and not exists (select 1 from public.leads l where l.organization_id = v_route.organization_id
                                                  and l.id = v_lead and l.deleted_at is null)) then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      if v_unstored then
        -- (807) ב: nothing is kept on the record; the text waits server-only on the forward rows until their jobs end
        v_forwarded := app.email_reply_forward_send(v_route.organization_id, null, v_route.job_id,
                                                    encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex'),
                                                    case when v_contact is null then v_lead end, v_contact, v_subject, v_text,
                                                    v_aligned, coalesce(v_reply, v_from));
        if v_forwarded = 'queued' then
          return jsonb_build_object('status', 'forwarded');
        end if;
        -- independent review: nobody got it, so nothing at all was kept (counted; the forward's own reason counted too)
        perform app.email_inbound_drop_note(v_route.organization_id, 'forward_none');
        return jsonb_build_object('status', 'not_kept');
      end if;
    else
      -- EML-03: only the person's own sent mail (From = their sign-in address, proven above), only while an active
      -- non-viewer member
      if not exists (select 1 from public.memberships m
                      where m.organization_id = v_route.organization_id and m.user_id = v_route.user_id
                        and m.status = 'active' and m.role <> 'viewer') then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      select lower(btrim(u.email)) into v_user_email from auth.users u where u.id = v_route.user_id;
      if v_from is null or v_user_email is null or v_from <> v_user_email then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      select coalesce(array_agg(distinct a), '{}') into v_addresses
        from (select app.email_inbound_address(x) as a
                from jsonb_array_elements(
                       case when jsonb_typeof(p_email -> 'to') = 'array' then p_email -> 'to' else '[]'::jsonb end
                       || case when jsonb_typeof(p_email -> 'cc') = 'array' then p_email -> 'cc' else '[]'::jsonb end) x
               limit 100) y
       where a is not null and a <> v_user_email;
      if cardinality(v_addresses) = 0 then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      for v_rec in
        select r.lead_id, r.contact_id from (
          select l.id as lead_id, null::uuid as contact_id, l.created_at from public.leads l
           where l.organization_id = v_route.organization_id and l.deleted_at is null and l.converted_at is null
             and lower(btrim(l.email)) = any (v_addresses)
          union
          select null::uuid, c.id, c.created_at from public.contacts c
           where c.organization_id = v_route.organization_id and c.deleted_at is null
             and (lower(btrim(c.email)) = any (v_addresses)
                  or c.id in (select ch.contact_id from public.contact_channels ch
                               where ch.organization_id = v_route.organization_id and ch.kind = 'email'
                                 and lower(btrim(ch.value)) = any (v_addresses)))
        ) r
        order by r.created_at desc, coalesce(r.lead_id, r.contact_id)
        limit 50
      loop
        exit when v_entries >= 20;
        -- a person's write on the record: only where the person may EDIT it (the edit rule, an edit share, the PRM-03
        -- edit scope)
        continue when not app.email_bcc_edit_ok(v_route.organization_id, v_rec.lead_id, v_rec.contact_id, v_route.user_id);
        insert into public.activities (organization_id, type, lead_id, contact_id, body, metadata, occurred_at, created_by)
        values (v_route.organization_id, 'email', v_rec.lead_id, v_rec.contact_id,
                left(app.ai_step_mention_plain(coalesce(
                  nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''), '(אימייל בלי תוכן)')), 10000),
                jsonb_build_object('kind', 'email_bcc', 'attachments', v_attachments),
                v_at, v_route.user_id)
        returning id into v_activity;
        v_first_activity := coalesce(v_first_activity, v_activity);
        v_entries := v_entries + 1;
      end loop;
      if v_entries = 0 then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      -- 021550: the attachments are kept once, as files of the first entry (the newest matching record), never per entry
      v_uploads := app.email_attachments_note(v_route.organization_id, null, v_first_activity, p_email -> 'attachment_files', true);
      if jsonb_array_length(v_uploads) > 0 then
        return jsonb_build_object('status', 'stored', 'entries', v_entries, 'uploads', v_uploads);
      end if;
      return jsonb_build_object('status', 'stored', 'entries', v_entries);
    end if;

    -- intake and reply: the email as an inbound message of the record, with its text and the sender's verdict
    insert into public.messages (organization_id, lead_id, contact_id, channel, direction, status, provider,
                                 provider_message_id, occurred_at)
    values (v_route.organization_id, case when v_contact is null then v_lead end, v_contact, 'email', 'inbound', 'received',
            v_provider, v_id, v_at)
    on conflict on constraint messages_provider_unique do nothing
    returning id into v_message;
    if v_message is null then
      -- the same provider message is already kept (another of our addresses took it): undo this attempt, keep nothing
      raise exception 'email already kept' using errcode = 'P0001', hint = 'email:duplicate';
    end if;
    insert into public.email_messages (organization_id, message_id, lead_id, contact_id, direction, subject, body,
                                       attachment_count, sender_verified, occurred_at)
    values (v_route.organization_id, v_message, case when v_contact is null then v_lead end, v_contact, 'inbound',
            v_subject, v_text, v_attachments, v_aligned, v_at);
    if v_route.kind = 'reply' then
      -- owner (783) א: the reply also goes to the person's own mailbox (its own exception block; counted when nobody)
      -- owners (806) א, (808) ג: the customer's address goes with it as the forward's Reply-To (judged at compose)
      perform app.email_reply_forward_send(v_route.organization_id, v_message, v_route.job_id,
                                           encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex'),
                                           null, null, null, null, v_aligned, coalesce(v_reply, v_from));
    end if;
    -- 021550: the attachments, as files of the record the message is kept on (the webhook uploads, then records each)
    -- delta review: a CAP-14 (leads-) email is never proven for the byte caps, whatever its alignment (any stranger's
    -- mailbox passes DMARC); an EML-04 reply is proven by the provider's raw DMARC verdict, since the reply token already
    -- limits who can write there
    v_uploads := app.email_attachments_note(v_route.organization_id, v_message, null, p_email -> 'attachment_files',
                                            v_route.kind = 'reply' and v_aligned);
    if jsonb_array_length(v_uploads) > 0 then
      return jsonb_build_object('status', 'stored', 'uploads', v_uploads);
    end if;
    return jsonb_build_object('status', 'stored');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    if v_hint = 'email:duplicate' then
      return jsonb_build_object('status', 'duplicate');
    elsif v_hint = 'rate_limited' or v_state in ('40P01', '40001', '55P03') then
      v_status := 'retry';
    elsif v_hint = 'email:refused' then
      v_status := 'refused';
    elsif v_hint = 'email:ignored' then
      v_status := 'ignored';
    else
      v_status := 'failed';
      raise warning 'inbound email not stored (%): %', v_route.organization_id, v_state;
    end if;
  end;
  if v_status <> 'retry' then
    perform app.email_inbound_drop_note(v_route.organization_id, v_status);
  end if;
  return jsonb_build_object('status', v_status);
end;
$$;
revoke all on function public.email_inbound(text, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.email_inbound(text, text, jsonb, boolean) to service_role;
-- lead intake's exception to the server role's 8 seconds (owner (660) א)
alter function public.email_inbound(text, text, jsonb, boolean) set statement_timeout = '60s';
