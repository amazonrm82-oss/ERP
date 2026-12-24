-- =============================================================================
-- 021630 GAP-07 (owner, 23 December 2026, answer (825) א): a person's external calendars, read from an ICS link
-- =============================================================================
-- Owner (825) א, word for word: "קריאה מקישור ICS (עד 3 לכל אדם, רענון כל 30 דקות, 365 ימים קדימה, אירועים כזמן חסום
-- בלבד לצורך זמינות ובדיקת התנגשויות; שם האירוע נראה רק לבעל היומן; כתובת ה-ICS מוצפנת כסוד INT-02; לא כותבים חזרה)."
-- One new OPS-04 job kind, calendar.pull, under answer (55)'s conditions (hard rule 5: ids only in the queue, bodies pinned
-- by md5 in test 540, its own "In use" line).
--
-- * public.external_calendars: one row per person, business and calendar (at most 3 a person and business). The person reads,
--   renames, switches off and deletes only their own rows, through a plain membership (app.membership_role: never a support
--   session); nobody else reads a row, so the event names (`events`) are seen by the calendar's owner only. The row is made
--   only through public.external_calendar_add (definer), because the address arrives encrypted: the app encrypts it with
--   INT-02's AES-256-GCM (src/features/integrations/crypto.ts, additional data = business, calendar id, "ics:<person>") and
--   the database keeps the envelope only, in app.external_calendar_secrets (RLS on, no grants), never the plain address. The
--   row keeps the host name only, for the screen. Every pull column is server-only.
-- * app.external_calendar_busy (RLS on, no grants): the calendar's busy time as one multirange, replaced (updated, never a
--   row removal) by every successful pull; app.external_busy_of(org, person) is its union over the person's active calendars
--   while they are an active member. Read by:
--     - app.booking_rep_slots (021436's body plus the external busy time: a slot whose meeting, with the type's buffers,
--       touches it is not offered; CAL-10/CAL-15 keep their rule, app.member_in_hours is unchanged: busy time is not hours);
--     - public.external_calendar_busy(org, people, from, to) (definer, any member of the business, at most 51 people and 45
--       days): the caller's OWN calendars as events with their names and all-day mark; anyone else's (or the caller's own in
--       a support session) only as merged busy stretches, never a name or an event boundary. The calendar screen draws them
--       ("תפוס" for others) and the meeting conflict warning (CAL-05) counts them.
--   Never written back to the provider, never in the CAL-07 feed (it reads meetings only).
-- * app.job_kinds() (021622's list) gains 'calendar.pull'; app.job_payload_ok() (021622's body, one more branch) takes
--   exactly {calendar_id}.
-- * pg_cron 'crm-external-calendars' (:04 and :34) runs app.queue_external_calendar_pulls(500): first ends a calendar's pull
--   whose job ended without a record; then, only while a worker asked for the kind in the last day, queues one job per active
--   calendar of an active member of a writable business with a stored envelope, none queued, last pulled 25 minutes ago or
--   more; after 3 failures in a row it waits 30 minutes x 2^(failures - 2), at most 6 hours. Oldest first, 500 a run.
-- * public.external_calendar_claim(job, lease) (service_role, the live lease only) re-checks the calendar (this job's, on,
--   its person an active member, the business writable, an envelope stored) and answers only {calendar_id, user_id,
--   time_zone, secret} (the envelope; the worker opens it in memory) or {refused}.
-- * public.external_calendar_record(job, lease, outcome, events, code, truncated) (service_role, the live lease only): on
--   'ok' judges every event again (app.external_calendar_events_ok: at most 2,000, {s, e, a, t} only, whole-second UTC
--   instants, end after start, at most 62 days long, ending after now - 1 day and starting before now + 366 days, a name of
--   at most 200 characters without control characters) and replaces the calendar's events and busy time; on 'failed'
--   keeps the last good busy time, counts the failure with a closed code, and after 3 failures in a row tells the person
--   once per business day (a 'system' notice naming their own calendar's label, entity external_calendar).
-- No line drops anything, no row is deleted, nothing is granted to anon. Safe to run twice.

-- ----------------------------------------------------------------------------
-- The job kind and its payload (ids only)
-- ----------------------------------------------------------------------------
create or replace function app.job_kinds() returns text[]
language sql immutable
set search_path = ''
as $$ select array['message.send', 'import.run', 'export.run', 'digest.send', 'report.send', 'invite.send', 'invoice.issue',
                   'payment_link.create', 'payment_link.refund', 'signup.send', 'billing.charge',
                   'documents.pull', 'documents.import', 'waitlist.send', 'billing.notice',
                   'computed.refresh', 'computed.number', 'webhook.deliver', 'ai.step', 'whatsapp.media',
                   'ads.event', 'ads.spend', 'recurring.charge', 'email.forward', 'accountant.invite', 'notify.email',
                   'calendar.pull']::text[] $$;
revoke all on function app.job_kinds() from public, anon, authenticated;

insert into app.job_kind_seen (kind) select k from unnest(app.job_kinds()) k on conflict (kind) do nothing;

-- the payload: 021622's body plus one branch, exactly {calendar_id} for calendar.pull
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
    -- CHN-03 (owner (829) ב): the accountant grant and the owner who invited, nothing else
    when p_kind = 'accountant.invite' then
      coalesce(
        coalesce((select bool_and(k in ('access_id', 'requested_by')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 2
        and jsonb_typeof(p_payload -> 'access_id') = 'string'
        and jsonb_typeof(p_payload -> 'requested_by') = 'string'
        and (p_payload ->> 'access_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'requested_by') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- USR-02, owner (823) ב: one notification (its id) and the person it is emailed to, nothing else
    when p_kind = 'notify.email' then
      coalesce(
        (select count(*) from jsonb_object_keys(p_payload)) = 2
        and jsonb_typeof(p_payload -> 'notification_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and (p_payload ->> 'notification_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- GAP-07, owner (825) א: one external calendar (its id), nothing else
    when p_kind = 'calendar.pull' then
      coalesce(
        (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'calendar_id') = 'string'
        and (p_payload ->> 'calendar_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    else false
  end
$function$;
revoke all on function app.job_payload_ok(text, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The calendars (the person's own rows), their envelopes and their busy time
-- ----------------------------------------------------------------------------
create table if not exists public.external_calendars (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  user_id          uuid not null,
  label            text not null,
  url_host         text not null,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  -- server only: the pull
  job_id           uuid,
  queued_at        timestamptz,
  last_pulled_at   timestamptz,
  last_ok_at       timestamptz,
  last_error_code  text,
  failing_since    timestamptz,
  fail_count       integer not null default 0,
  notified_on      date,
  -- server only: the events of the last good pull, read only by the calendar's owner (RLS)
  events           jsonb not null default '[]'::jsonb,
  event_count      integer not null default 0,
  truncated        boolean not null default false,
  unique (organization_id, id),
  foreign key (organization_id, user_id) references public.memberships (organization_id, user_id) on delete cascade,
  constraint external_calendars_label check (char_length(btrim(label)) between 1 and 60 and label !~ '[[:cntrl:]]'),
  constraint external_calendars_host check (url_host ~ '^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$'),
  constraint external_calendars_code check (last_error_code is null or last_error_code ~ '^[a-z_]{1,40}$'),
  constraint external_calendars_events check (jsonb_typeof(events) = 'array'),
  constraint external_calendars_counts check (event_count between 0 and 2000 and fail_count >= 0)
);
create index if not exists external_calendars_person_idx on public.external_calendars (organization_id, user_id);
create index if not exists external_calendars_due_idx on public.external_calendars (last_pulled_at nulls first) where is_active;
alter table public.external_calendars enable row level security;
revoke all on public.external_calendars from public, anon, authenticated;
grant select, delete on public.external_calendars to authenticated;
grant update (label, is_active) on public.external_calendars to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'external_calendars' and policyname = 'external_calendars_select') then
    create policy external_calendars_select on public.external_calendars for select to authenticated
      using (user_id = (select auth.uid()) and app.membership_role(organization_id) is not null);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'external_calendars' and policyname = 'external_calendars_update') then
    create policy external_calendars_update on public.external_calendars for update to authenticated
      using (user_id = (select auth.uid()) and app.membership_role(organization_id) is not null)
      with check (user_id = (select auth.uid()) and app.membership_role(organization_id) is not null);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'external_calendars' and policyname = 'external_calendars_delete') then
    create policy external_calendars_delete on public.external_calendars for delete to authenticated
      using (user_id = (select auth.uid()) and app.membership_role(organization_id) is not null);
  end if;
end;
$$;

create or replace trigger external_calendars_touch before update on public.external_calendars
  for each row execute function app.touch_row();

-- the address's INT-02 envelope, never the plain address (no grants)
create table if not exists app.external_calendar_secrets (
  calendar_id      uuid primary key,
  organization_id  uuid not null,
  ciphertext       text not null,
  created_at       timestamptz not null default now(),
  foreign key (organization_id, calendar_id) references public.external_calendars (organization_id, id) on delete cascade,
  constraint external_calendar_secrets_envelope
    check (char_length(ciphertext) <= 12100 and ciphertext ~ '^ps1\.[0-9]{1,4}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$')
);
alter table app.external_calendar_secrets enable row level security;
revoke all on app.external_calendar_secrets from public, anon, authenticated, service_role;

-- the busy time of the last good pull (no grants; replaced by every good pull)
create table if not exists app.external_calendar_busy (
  calendar_id      uuid primary key,
  organization_id  uuid not null,
  user_id          uuid not null,
  busy             tstzmultirange not null default '{}'::tstzmultirange,
  updated_at       timestamptz not null default now(),
  foreign key (organization_id, calendar_id) references public.external_calendars (organization_id, id) on delete cascade
);
create index if not exists external_calendar_busy_person_idx on app.external_calendar_busy (organization_id, user_id);
alter table app.external_calendar_busy enable row level security;
revoke all on app.external_calendar_busy from public, anon, authenticated, service_role;

-- A person's busy time from their external calendars: the union of their ACTIVE calendars' busy time while they are an active
-- member of the business ('{}' otherwise). For the definers below only.
create or replace function app.external_busy_of(p_org uuid, p_user uuid) returns tstzmultirange
language sql stable security definer
set search_path = ''
as $$
  select coalesce(range_agg(r), '{}'::tstzmultirange)
    from app.external_calendar_busy b
    join public.external_calendars c on c.organization_id = b.organization_id and c.id = b.calendar_id and c.is_active
    join public.memberships m on m.organization_id = b.organization_id and m.user_id = b.user_id and m.status = 'active'
    cross join lateral unnest(b.busy) r
   where b.organization_id = p_org and b.user_id = p_user
$$;
revoke all on function app.external_busy_of(uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Adding a calendar (the person's own session; the app encrypted the address)
-- ----------------------------------------------------------------------------
create or replace function app.external_calendar_max() returns integer
language sql immutable
set search_path = ''
as $$ select 3 $$;
revoke all on function app.external_calendar_max() from public, anon, authenticated, service_role;

create or replace function public.external_calendar_add(p_org uuid, p_id uuid, p_label text, p_host text, p_envelope text)
returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_label text := btrim(coalesce(p_label, ''));
begin
  if v_user is null or p_org is null or app.membership_role(p_org) is null or app.support_session(p_org) then
    raise exception 'not a member of this organization' using errcode = '42501';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the business does not accept changes' using errcode = 'P0001', hint = 'external_calendar:closed';
  end if;
  if p_id is null or char_length(v_label) not between 1 and 60 or v_label ~ '[[:cntrl:]]'
     or p_host is null or p_host !~ '^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$'
     or p_envelope is null or char_length(p_envelope) > 12100 or p_envelope !~ '^ps1\.[0-9]{1,4}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$' then
    raise exception 'invalid calendar' using errcode = 'P0001', hint = 'external_calendar:invalid';
  end if;
  -- one person's calendars in this business, judged under a lock per person and business
  perform pg_advisory_xact_lock(hashtextextended('external_calendars:' || p_org::text || ':' || v_user::text, 0));
  if (select count(*) from public.external_calendars c where c.organization_id = p_org and c.user_id = v_user)
     >= app.external_calendar_max() then
    raise exception 'too many calendars' using errcode = 'P0001', hint = 'external_calendar:max';
  end if;
  insert into public.external_calendars (id, organization_id, user_id, label, url_host)
  values (p_id, p_org, v_user, v_label, p_host);
  insert into app.external_calendar_secrets (calendar_id, organization_id, ciphertext) values (p_id, p_org, p_envelope);
  insert into app.external_calendar_busy (calendar_id, organization_id, user_id) values (p_id, p_org, v_user);
  return p_id;
end;
$$;
revoke all on function public.external_calendar_add(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.external_calendar_add(uuid, uuid, text, text, text) to authenticated;

-- ----------------------------------------------------------------------------
-- The worker's two functions (service_role, the job's live lease only)
-- ----------------------------------------------------------------------------
create or replace function app.external_calendar_job(p_job uuid, p_lease uuid) returns app.jobs
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'calendar.pull' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() or not app.job_payload_ok('calendar.pull', v_job.payload) then
    return null;
  end if;
  return v_job;
end;
$$;
revoke all on function app.external_calendar_job(uuid, uuid) from public, anon, authenticated, service_role;

-- why the calendar cannot be pulled now (null = it can)
create or replace function app.external_calendar_refusal(p_cal public.external_calendars) returns text
language sql stable security definer
set search_path = ''
as $$
  select case
    when not p_cal.is_active then 'off'
    when not exists (select 1 from public.memberships m where m.organization_id = p_cal.organization_id
                       and m.user_id = p_cal.user_id and m.status = 'active') then 'member_off'
    when not app.org_writable(p_cal.organization_id) then 'business_off'
    when not exists (select 1 from app.external_calendar_secrets s where s.organization_id = p_cal.organization_id
                       and s.calendar_id = p_cal.id) then 'no_secret'
    else null
  end
$$;
revoke all on function app.external_calendar_refusal(public.external_calendars) from public, anon, authenticated, service_role;

create or replace function public.external_calendar_claim(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_cal public.external_calendars;
  v_code text;
  v_secret text;
  v_zone text;
begin
  v_job := app.external_calendar_job(p_job, p_lease);
  if v_job.id is null then
    return jsonb_build_object('refused', 'stale');
  end if;
  select * into v_cal from public.external_calendars c
   where c.id = (v_job.payload ->> 'calendar_id')::uuid and c.organization_id = v_job.organization_id
   for update;
  if v_cal.id is null then
    return jsonb_build_object('refused', 'gone');
  end if;
  if v_cal.job_id is distinct from v_job.id then
    return jsonb_build_object('refused', 'invalid');
  end if;
  v_code := app.external_calendar_refusal(v_cal);
  if v_code is not null then
    update public.external_calendars c set job_id = null where c.id = v_cal.id;
    return jsonb_build_object('refused', v_code);
  end if;
  update public.external_calendars c set last_pulled_at = now() where c.id = v_cal.id;
  select s.ciphertext into v_secret from app.external_calendar_secrets s
   where s.organization_id = v_cal.organization_id and s.calendar_id = v_cal.id;
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_cal.organization_id;
  return jsonb_build_object(
    'calendar_id', v_cal.id,
    'user_id', v_cal.user_id,
    'time_zone', coalesce(v_zone, 'Asia/Jerusalem'),
    'secret', v_secret);
end;
$$;
revoke all on function public.external_calendar_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.external_calendar_claim(uuid, uuid) to service_role;

-- the events a pull answered: at most 2,000, each exactly {s, e, a, t}; s and e whole-second UTC instants
-- (YYYY-MM-DDTHH:MM:SSZ), e after s, at most 62 days long, ending after now - 1 day and starting before now + 366 days;
-- a a boolean (all day); t null or a name of 1..200 characters without control characters
create or replace function app.external_calendar_events_ok(p_events jsonb) returns boolean
language plpgsql stable
set search_path = ''
as $$
declare
  r jsonb;
  v_s timestamptz;
  v_e timestamptz;
begin
  if p_events is null or jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) > 2000 then
    return false;
  end if;
  for r in select x from jsonb_array_elements(p_events) x loop
    if jsonb_typeof(r) <> 'object'
       or exists (select 1 from jsonb_object_keys(r) k where k not in ('s', 'e', 'a', 't'))
       or jsonb_typeof(r -> 's') is distinct from 'string' or jsonb_typeof(r -> 'e') is distinct from 'string'
       or jsonb_typeof(r -> 'a') is distinct from 'boolean'
       or (r ->> 's') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
       or (r ->> 'e') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$' then
      return false;
    end if;
    if r ? 't' and jsonb_typeof(r -> 't') <> 'null'
       and (jsonb_typeof(r -> 't') <> 'string' or char_length(r ->> 't') not between 1 and 200 or (r ->> 't') ~ '[[:cntrl:]]') then
      return false;
    end if;
    begin
      v_s := (r ->> 's')::timestamptz;
      v_e := (r ->> 'e')::timestamptz;
    exception when others then
      return false;
    end;
    if v_e <= v_s or v_e - v_s > interval '62 days' or v_e <= now() - interval '1 day' or v_s >= now() + interval '366 days' then
      return false;
    end if;
  end loop;
  return true;
end;
$$;
revoke all on function app.external_calendar_events_ok(jsonb) from public, anon, authenticated, service_role;

-- the closed list of failure codes the worker may record (anything else is kept as 'other')
create or replace function app.external_calendar_codes() returns text[]
language sql immutable
set search_path = ''
as $$ select array['url_invalid', 'dns_failed', 'address_refused', 'connect_failed', 'tls_failed', 'timeout', 'redirect',
                   'http_status', 'too_large', 'not_calendar', 'secret_unreadable', 'invalid_events', 'other']::text[] $$;
revoke all on function app.external_calendar_codes() from public, anon, authenticated, service_role;

create or replace function public.external_calendar_record(p_job uuid, p_lease uuid, p_outcome text, p_events jsonb default null,
                                                           p_code text default null, p_truncated boolean default false)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_cal public.external_calendars;
  v_code text;
  v_events jsonb;
  v_busy tstzmultirange;
  v_today date;
begin
  v_job := app.external_calendar_job(p_job, p_lease);
  if v_job.id is null then
    return jsonb_build_object('refused', 'stale');
  end if;
  select * into v_cal from public.external_calendars c
   where c.id = (v_job.payload ->> 'calendar_id')::uuid and c.organization_id = v_job.organization_id
   for update;
  if v_cal.id is null or v_cal.job_id is distinct from v_job.id then
    return jsonb_build_object('status', 'finished');
  end if;
  if p_outcome = 'ok' then
    if not coalesce(app.external_calendar_events_ok(p_events), false) then
      p_outcome := 'failed';
      p_code := 'invalid_events';
    else
      select coalesce(jsonb_agg(x order by x ->> 's', x ->> 'e'), '[]'::jsonb),
             coalesce(range_agg(tstzrange((x ->> 's')::timestamptz, (x ->> 'e')::timestamptz)), '{}'::tstzmultirange)
        into v_events, v_busy
        from jsonb_array_elements(p_events) x;
      update public.external_calendars c
         set events = v_events, event_count = jsonb_array_length(v_events), truncated = coalesce(p_truncated, false),
             last_ok_at = now(), last_error_code = null, failing_since = null, fail_count = 0, job_id = null
       where c.id = v_cal.id;
      insert into app.external_calendar_busy (calendar_id, organization_id, user_id, busy, updated_at)
      values (v_cal.id, v_cal.organization_id, v_cal.user_id, v_busy, now())
      on conflict (calendar_id) do update set busy = excluded.busy, user_id = excluded.user_id, updated_at = now();
      return jsonb_build_object('status', 'done', 'events', jsonb_array_length(v_events));
    end if;
  end if;
  if p_outcome = 'failed' then
    v_code := case when p_code = any (app.external_calendar_codes()) then p_code else 'other' end;
    update public.external_calendars c
       set last_error_code = v_code, failing_since = coalesce(c.failing_since, now()), fail_count = c.fail_count + 1,
           job_id = null
     where c.id = v_cal.id
     returning * into v_cal;
    -- after 3 failures in a row, the person is told once per business day (their own calendar's label only)
    select (now() at time zone app.intake_zone(o.timezone))::date into v_today from public.organizations o
     where o.id = v_cal.organization_id;
    if v_cal.fail_count >= 3 and v_today is not null and v_cal.notified_on is distinct from v_today
       and exists (select 1 from public.memberships m where m.organization_id = v_cal.organization_id
                     and m.user_id = v_cal.user_id and m.status = 'active') then
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      values (v_cal.organization_id, v_cal.user_id, 'system', 'היומן החיצוני לא מתעדכן',
              'לא הצלחנו לקרוא את היומן "' || v_cal.label || '" כמה פעמים ברצף. כדאי לבדוק שהקישור עדיין תקף, בחשבון שלי.',
              'external_calendar', v_cal.id);
      update public.external_calendars c set notified_on = v_today where c.id = v_cal.id;
    end if;
    return jsonb_build_object('status', 'failed', 'code', v_code);
  end if;
  return jsonb_build_object('refused', 'invalid');
end;
$$;
revoke all on function public.external_calendar_record(uuid, uuid, text, jsonb, text, boolean) from public, anon, authenticated;
grant execute on function public.external_calendar_record(uuid, uuid, text, jsonb, text, boolean) to service_role;

-- ----------------------------------------------------------------------------
-- The queue: pg_cron every 30 minutes
-- ----------------------------------------------------------------------------
create or replace function app.queue_external_calendar_pulls(p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  r record;
  v_job uuid;
  v_n integer := 0;
  v_limit integer := greatest(coalesce(p_limit, 0), 0);
begin
  -- a pull whose job ended without a record (died, refused, gone) frees its calendar
  update public.external_calendars c set job_id = null
   where c.job_id is not null and c.queued_at < now() - interval '30 minutes'
     and not exists (select 1 from app.jobs j where j.id = c.job_id and j.status in ('queued', 'running', 'failed'));
  if v_limit = 0 then
    return 0;
  end if;
  if not exists (select 1 from app.job_kind_seen s where s.kind = 'calendar.pull' and s.last_claimed_at > now() - interval '1 day') then
    return 0;
  end if;
  for r in
    select c.id, c.organization_id
      from public.external_calendars c
      join public.memberships m on m.organization_id = c.organization_id and m.user_id = c.user_id and m.status = 'active'
     where c.is_active and c.job_id is null
       and exists (select 1 from app.external_calendar_secrets s where s.organization_id = c.organization_id and s.calendar_id = c.id)
       and (c.last_pulled_at is null or c.last_pulled_at < now() - interval '25 minutes')
       -- after 3 failures in a row: 30 minutes x 2^(failures - 2), at most 6 hours
       and (c.fail_count < 3 or c.last_pulled_at is null
            or c.last_pulled_at < now() - least(interval '30 minutes' * power(2, least(c.fail_count - 2, 4)), interval '6 hours'))
       and app.org_writable(c.organization_id)
     order by c.last_pulled_at nulls first, c.id
     limit v_limit
     for update of c skip locked
  loop
    v_job := app.enqueue_job(r.organization_id, 'calendar.pull', jsonb_build_object('calendar_id', r.id));
    update public.external_calendars c set job_id = v_job, queued_at = now() where c.id = r.id;
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.queue_external_calendar_pulls(integer) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- twice an hour (test 438's bound: :04 and :34 have room in every hour)
    perform cron.schedule('crm-external-calendars', '4,34 * * * *', 'select app.queue_external_calendar_pulls();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Reading the busy time (the calendar screen and the conflict warning)
-- ----------------------------------------------------------------------------
-- Any member of the business; at most 51 people and 45 days. The caller's OWN active calendars come as events with their
-- names (never in a support session); anyone else's only as merged busy stretches with no name (all_day null).
create or replace function public.external_calendar_busy(p_org uuid, p_users uuid[], p_from timestamptz, p_to timestamptz)
returns table (user_id uuid, starts_at timestamptz, ends_at timestamptz, all_day boolean, summary text)
language plpgsql stable security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_me uuid := (select auth.uid());
  v_own boolean;
begin
  if p_org is null or not app.is_member(p_org) then
    raise exception 'not a member of this organization' using errcode = '42501';
  end if;
  if p_users is null or p_from is null or p_to is null
     or cardinality(p_users) > 51 or p_to <= p_from or p_to > p_from + interval '45 days' then
    raise exception 'invalid arguments' using errcode = '22023';
  end if;
  v_own := v_me is not null and v_me = any (p_users) and not app.support_session(p_org)
           and app.membership_role(p_org) is not null;
  return query
  with mine as (
    select c.user_id, (x ->> 's')::timestamptz as s, (x ->> 'e')::timestamptz as e, (x ->> 'a')::boolean as a,
           nullif(x ->> 't', '') as t
      from public.external_calendars c
      join public.memberships m on m.organization_id = c.organization_id and m.user_id = c.user_id and m.status = 'active'
      cross join lateral jsonb_array_elements(c.events) x
     where v_own and c.organization_id = p_org and c.user_id = v_me and c.is_active
  ),
  others as (
    select u.uid as user_id, lower(r) as s, upper(r) as e
      from (select distinct x as uid from unnest(p_users) x where not v_own or x <> v_me) u
      cross join lateral unnest(app.external_busy_of(p_org, u.uid) * tstzmultirange(tstzrange(p_from, p_to))) r
  )
  select m.user_id, m.s, m.e, m.a, m.t from mine m where m.s < p_to and m.e > p_from
  union all
  select o.user_id, o.s, o.e, null::boolean, null::text from others o
  order by 2, 3, 1
  limit 1000;
end;
$$;
revoke all on function public.external_calendar_busy(uuid, uuid[], timestamptz, timestamptz) from public, anon;
grant execute on function public.external_calendar_busy(uuid, uuid[], timestamptz, timestamptz) to authenticated;

-- ----------------------------------------------------------------------------
-- Booking pages: a rep's external busy time is not offered (021436's body plus three lines: v_external, read once, and the
-- slot's meeting with the type's buffers must not touch it). Working hours (app.member_in_hours) are unchanged.
-- ----------------------------------------------------------------------------
create or replace function app.booking_rep_slots(p_page_id uuid, p_user uuid, p_from date, p_days integer,
                                                 p_ignore_since timestamptz default null, p_ignore_meeting uuid default null)
returns setof timestamptz
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_page public.booking_pages;
  v_type public.meeting_types;
  v_org_zone text;
  v_zone text;
  v_own jsonb;
  v_profile_zone text;
  v_org_hours jsonb;
  v_hours jsonb;
  v_hours_zone text;
  v_today date;
  v_first date;
  v_last date;
  v_avail tstzmultirange;
  v_closed tstzmultirange;
  -- GAP-07: the rep's external calendars' busy time
  v_external tstzmultirange;
begin
  select * into v_page from public.booking_pages b where b.id = p_page_id;
  select * into v_type from public.meeting_types t where t.organization_id = v_page.organization_id and t.id = v_page.meeting_type_id;
  if v_page.id is null or v_type.id is null or p_user is null then
    return;
  end if;
  select app.intake_zone(o.timezone) into v_org_zone from public.organizations o where o.id = v_page.organization_id;
  select p.working_hours, p.timezone into v_own, v_profile_zone from public.profiles p where p.id = p_user;
  v_zone := case when v_profile_zone is null then v_org_zone else app.intake_zone(v_profile_zone) end;
  select c.working_hours into v_org_hours from public.org_calendar_settings c where c.organization_id = v_page.organization_id;
  -- working hours are needed: the rep's own or the business's (none = no slots, not "all day")
  if v_org_zone is null or (v_own is null and v_org_hours is null) then
    return;
  end if;
  v_hours := coalesce(v_own, v_org_hours);
  v_hours_zone := case when v_own is not null then v_zone else v_org_zone end;

  v_today := (now() at time zone v_org_zone)::date;
  v_first := greatest(p_from, v_today);
  v_last := least(p_from + least(greatest(p_days, 1), 7) - 1, v_today + v_page.max_days_ahead);
  if v_first > v_last then
    return;
  end if;

  -- the hours, a day around the window on each side (zones differ)
  select coalesce(range_agg(tstzrange(b.lo, b.hi)), '{}'::tstzmultirange)
    into v_avail
    from generate_series((v_first - 2)::timestamp, (v_last + 2)::timestamp, interval '1 day') g(day)
    cross join lateral (select g.day::date as d) dd
    cross join lateral (select v_hours -> (array['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'])[extract(dow from dd.d)::int + 1] as v) dv
    cross join lateral jsonb_array_elements(case when jsonb_typeof(dv.v) = 'array' then dv.v
                                                 when jsonb_typeof(dv.v) = 'object' then jsonb_build_array(dv.v)
                                                 else '[]'::jsonb end) r
    cross join lateral (
      select (dd.d + (r.value ->> 'start')::time) at time zone v_hours_zone as lo,
             case when r.value ->> 'end' = '23:59' then (dd.d + 1)::timestamp at time zone v_hours_zone
                  else (dd.d + (r.value ->> 'end')::time) at time zone v_hours_zone end as hi) b
   -- a range that a clock change empties (or turns around) holds nothing
   where jsonb_typeof(v_hours) = 'object' and b.lo < b.hi;

  -- closed: the business's rest days and holidays (its zone), the rep's leave (the rep's zone)
  select coalesce(range_agg(x.r), '{}'::tstzmultirange) into v_closed
    from (
      select tstzrange(g.day at time zone v_org_zone, (g.day + interval '1 day') at time zone v_org_zone) as r
        from generate_series((v_first - 2)::timestamp, (v_last + 2)::timestamp, interval '1 day') g(day)
       where app.org_rest_day(v_page.organization_id, g.day::date)
      union all
      select tstzrange(l.starts_on::timestamp at time zone v_zone, (l.ends_on + 1)::timestamp at time zone v_zone)
        from public.member_leaves l
       where l.organization_id = v_page.organization_id and l.user_id = p_user
         and l.ends_on >= v_first - 2 and l.starts_on <= v_last + 2
    ) x;
  v_avail := v_avail - v_closed;
  v_external := app.external_busy_of(v_page.organization_id, p_user);

  return query
  with candidates as (
    select (local_t at time zone v_org_zone) as starts_at
      from generate_series(v_first::timestamp, v_last::timestamp + interval '1 day' - make_interval(mins => v_page.slot_step_minutes),
                           make_interval(mins => v_page.slot_step_minutes)) local_t
  )
  select c.starts_at
    from candidates c
   where c.starts_at >= now() + make_interval(mins => v_page.min_notice_minutes)
     and v_avail @> tstzrange(c.starts_at, c.starts_at + make_interval(mins => v_type.duration_minutes))
     -- GAP-07: the meeting, with the type's buffers, never on the rep's external busy time
     and not (v_external && tstzrange(c.starts_at - make_interval(mins => v_type.buffer_before_minutes),
                                      c.starts_at + make_interval(mins => v_type.duration_minutes + v_type.buffer_after_minutes)))
     and not exists (
       select 1 from public.meetings mt
        where mt.organization_id = v_page.organization_id
          and mt.status not in ('cancelled', 'no_show')
          and (p_ignore_since is null or mt.created_at < p_ignore_since)
          -- CAL-10b: the meeting being moved never blocks its own new time
          and (p_ignore_meeting is null or mt.id <> p_ignore_meeting)
          and (mt.owner_id = p_user
               or exists (select 1 from public.meeting_participants mp
                           where mp.organization_id = v_page.organization_id and mp.meeting_id = mt.id
                             and mp.user_id = p_user))
          -- a first cut on the index: buffers are at most 240 minutes each
          and mt.starts_at < c.starts_at + make_interval(mins => v_type.duration_minutes + v_type.buffer_after_minutes) + interval '240 minutes'
          and mt.ends_at > c.starts_at - make_interval(mins => v_type.buffer_before_minutes) - interval '240 minutes'
          and (
            -- the new meeting inside another's busy time
            (mt.starts_at - make_interval(mins => mt.buffer_before_minutes) < c.starts_at + make_interval(mins => v_type.duration_minutes)
             and mt.ends_at + make_interval(mins => mt.buffer_after_minutes) > c.starts_at)
            -- or its own buffers on another meeting
            or (mt.starts_at < c.starts_at + make_interval(mins => v_type.duration_minutes + v_type.buffer_after_minutes)
                and mt.ends_at > c.starts_at - make_interval(mins => v_type.buffer_before_minutes))))
   order by c.starts_at;
end;
$$;
revoke all on function app.booking_rep_slots(uuid, uuid, date, integer, timestamptz, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Retention: public.external_calendars.job_id names a queue job, so it joins THE list of reference columns (021622's body
-- plus that row); the nightly jobs purge never removes a job it names.
-- ----------------------------------------------------------------------------
create index if not exists external_calendars_job_idx on public.external_calendars (job_id) where job_id is not null;
-- every column that holds an app.jobs id (keep in step: test 534 compares it with the catalogue)
create or replace function app.job_reference_columns()
returns table (table_name text, column_name text)
-- definer only because its text names app tables (test 01 refuses an invoker that does); it reads nothing
language sql immutable security definer
set search_path = ''
as $$
  values
    ('app.ad_events', 'job_id'),
    ('app.ad_spend_pulls', 'job_id'),
    ('app.ai_step_jobs', 'job_id'),
    ('app.billing_notice_sends', 'job_id'),
    ('app.billing_requests', 'job_id'),
    ('app.collection_reminders_sent', 'customer_job_id'),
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
    ('app.notify_email_sends', 'job_id'),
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
    ('app.whatsapp_media', 'job_id'),
    ('app.whatsapp_sends', 'job_id'),
    ('public.background_requests', 'queue_job_id'),
    ('public.computed_field_states', 'job_id'),
    ('public.external_calendars', 'job_id'),
    ('public.messages', 'job_id'),
    ('public.recurring_charges', 'job_id'),
    ('public.webhook_deliveries', 'job_id'),
    -- not named *job_id*: WhatsApp wallet charges and refunds name their job here (app.whatsapp_balance_charge(.., p_job))
    ('app.whatsapp_balance_movements', 'ref_id')
$$;
revoke all on function app.job_reference_columns() from public, anon, authenticated, service_role;
