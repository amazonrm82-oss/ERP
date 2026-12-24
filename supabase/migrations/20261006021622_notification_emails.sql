-- =============================================================================
-- 021622 USR-02 (owner, 23 December 2026, answer (823) ב): a notification email for three kinds only
-- =============================================================================
-- Owner (823) ב, word for word: "מייל רק על ליד חדש, אזכור ומשימה שהוקצתה; מתג לכל סוג בהגדרות ההתראות, כבוי כברירת מחדל,
-- שעות שקט חלות, לא בסשן תמיכה." One new OPS-04 job kind, notify.email, under answer (55)'s conditions (hard rule 5: ids
-- only in the queue, bodies pinned by md5, its own "In use" line).
--
-- * public.digest_settings.notify_email_kinds (text[], '{}' by default = every switch off): the person's own switch per kind,
--   per business, on the person's own settings row (the row of the daily summary and EML-04's switch; client insert/update
--   grants, its policies: own row, a plain membership, never a support session). Only 'lead_new', 'mention' and 'assigned'
--   (= app.notify_email_kinds(); 'assigned' is emailed only for a task: "משימה שהוקצתה").
-- * app.job_kinds() (021616's list) gains 'notify.email'; app.job_payload_ok() (021616's body, one more branch) takes exactly
--   {notification_id, user_id}. Never an address, a name or a text in the queue.
-- * app.notify_email_sends (RLS on, no grants): one row per notification (FK cascade, so a purged notification takes its row),
--   with its business, person, kind, job and when the composer answered.
-- * AFTER INSERT trigger notifications_zz_notify_email (app.notify_email_queue, definer, no grants): queues one job for a new
--   notification of those kinds when ALL hold: a worker asked for the kind in the last day; the notice is about a lead,
--   contact, company, deal or task (lead_new: a lead; assigned: a task only); the person did not cause it (auth.uid() is not
--   the recipient); the session is not a support session of the business; the business is open (not deleted, closed or
--   waiting for deletion); the person is an active member whose switch for that kind is on; owner (844) א: a lead_new only
--   while the lead's owner_id is the recipient (never an unowned lead offered to take, never a colleague's), judged before
--   the caps; and the caps (app.notify_email_limits: 10 a person an hour, 50 a person in 24 hours across businesses, 500 a
--   business in 24 hours; a transaction may only lower them; soft: two transactions at the same moment may pass one by one).
--   Quiet hours (owner: "שעות שקט חלות"; (843) ב): during the person's window, in the business's zone, a mention or
--   assigned-task email is queued for the window's end (app.quiet_hours_end); a kind the phone push never holds
--   (app.quiet_hours_exempt_kinds(): lead_new) goes at once. A muted kind never reaches this trigger (its row is dropped
--   before insert). Its own exception block: a failure warns and never fails the write that made the notification;
--   40P01/40001/55P03 are re-raised.
-- * public.notify_email_compose(job, lease) (service_role, the live lease only): re-checks the queued row is this job's, the
--   notification still exists for that person and is UNREAD (read in the bell = no email, 'read'), the business is open, the
--   person is still an active member, the switch is still on, the record is live, a lead_new's lead is still the person's
--   own ('not_owner'), the person still reads the record (app.user_can_read_record and the PRM-03 view scope,
--   app.user_role_scope_covers; deputies are not judged here, so such a notice is refused 'cannot_read', the safe side), and
--   the sign-in address is plain (app.email_address_ok). Inside the person's quiet hours (a window set after the job was
--   queued) a mention or assigned-task job is handed back uncounted for the window's end ({waiting: 'quiet_hours'}, as
--   job_message_may_send hands back a message outside sending hours); never a lead_new. It answers ONLY {to, business_name,
--   kind, record_type, record_name, link_path}, {waiting} or {refused}; a refusal is final. Owner (849) ב: record_name is the
--   lead's, contact's, company's or deal's name or the task's title, through WEB-05's name rule (app.signup_business_name:
--   control, bidi and invisible characters stripped, cut to 80, a link, '@' or '://' = null), never a phone, an email, a
--   note's body or a mention's text (a name holding a run of 7 or more digits by that function's rule is not sent,
--   app.notify_email_has_phone); null while the business's PRV-05 sensitive mode is on (app.org_sensitive_mode), judged
--   at send time.
-- * The text is fixed in TypeScript (src/features/notify-emails/email.ts, DRAFT wording `notify-email-draft-1`), from "מקסוז"
--   <RESEND_FROM>, no reply-to and no unsubscribe header, a link into the app only.
-- No line drops anything, no row is deleted, nothing is granted to anon. Safe to run twice.

create or replace function app.job_kinds() returns text[]
language sql immutable
set search_path = ''
as $$ select array['message.send', 'import.run', 'export.run', 'digest.send', 'report.send', 'invite.send', 'invoice.issue',
                   'payment_link.create', 'payment_link.refund', 'signup.send', 'billing.charge',
                   'documents.pull', 'documents.import', 'waitlist.send', 'billing.notice',
                   'computed.refresh', 'computed.number', 'webhook.deliver', 'ai.step', 'whatsapp.media',
                   'ads.event', 'ads.spend', 'recurring.charge', 'email.forward', 'accountant.invite', 'notify.email']::text[] $$;
revoke all on function app.job_kinds() from public, anon, authenticated;

insert into app.job_kind_seen (kind) select k from unnest(app.job_kinds()) k on conflict (kind) do nothing;

-- the payload: 021616's body plus one branch, exactly {notification_id, user_id} for notify.email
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
    else false
  end
$function$;
revoke all on function app.job_payload_ok(text, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The three kinds, and the person's switch per kind (off by default)
-- ----------------------------------------------------------------------------
create or replace function app.notify_email_kinds() returns text[]
language sql immutable
set search_path = ''
as $$ select array['lead_new', 'mention', 'assigned']::text[] $$;
revoke all on function app.notify_email_kinds() from public, anon, authenticated, service_role;

alter table public.digest_settings add column if not exists notify_email_kinds text[] not null default '{}'
  constraint digest_settings_notify_email_kinds
    check (notify_email_kinds <@ array['lead_new', 'mention', 'assigned']::text[] and cardinality(notify_email_kinds) <= 3);
grant insert (notify_email_kinds), update (notify_email_kinds) on public.digest_settings to authenticated;

-- ----------------------------------------------------------------------------
-- Once per notification (schema app: RLS on, no grants; cascades with the notification and the business)
-- ----------------------------------------------------------------------------
create table if not exists app.notify_email_sends (
  notification_id uuid primary key references public.notifications (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id         uuid not null,
  kind            text not null check (kind in ('lead_new', 'mention', 'assigned')),
  queued_at       timestamptz not null default now(),
  job_id          uuid,
  composed_at     timestamptz
);
create index if not exists notify_email_sends_user_idx on app.notify_email_sends (user_id, queued_at);
create index if not exists notify_email_sends_org_idx on app.notify_email_sends (organization_id, queued_at);
create index if not exists notify_email_sends_job_idx on app.notify_email_sends (job_id);
alter table app.notify_email_sends enable row level security;
revoke all on app.notify_email_sends from public, anon, authenticated, service_role;

-- the caps: a person an hour, a person in 24 hours (across businesses), a business in 24 hours (a transaction-local setting
-- may only lower a cap, never raise it)
create or replace function app.notify_email_limits(out per_person_hour integer, out per_person_day integer, out per_business_day integer)
language sql stable
set search_path = ''
as $$
  select least(10, greatest(1, coalesce(nullif(current_setting('app.notify_email_per_person_hour', true), '')::integer, 10))),
         least(50, greatest(1, coalesce(nullif(current_setting('app.notify_email_per_person_day', true), '')::integer, 50))),
         least(500, greatest(1, coalesce(nullif(current_setting('app.notify_email_per_business_day', true), '')::integer, 500)))
$$;
revoke all on function app.notify_email_limits() from public, anon, authenticated, service_role;

-- the end of the person's quiet hours at p_at in the business's zone, or null (no window, outside it, or a zone the server
-- does not know)
create or replace function app.notify_email_quiet_end(p_user uuid, p_org uuid, p_at timestamptz) returns timestamptz
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_from time;
  v_until time;
  v_zone text;
begin
  select s.quiet_from, s.quiet_until into v_from, v_until from public.notification_settings s where s.user_id = p_user;
  if v_from is null or v_until is null then
    return null;
  end if;
  select o.timezone into v_zone from public.organizations o where o.id = p_org;
  if v_zone is null or not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = v_zone) then
    return null;
  end if;
  return app.quiet_hours_end(v_from, v_until, v_zone, p_at);
end;
$$;
revoke all on function app.notify_email_quiet_end(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;

-- review (owner (849) ב, never a phone): one explicit rule, the same in SQL and TS and never read from the database's
-- ctype or collation. After NFKC a character is a DIGIT when it is 0-9, U+0660-0669 or U+06F0-06F9; it BREAKS a run when
-- it is A-Z, a-z, U+00C0-024F (Latin letters with accents), U+05D0-05EA (Hebrew letters), U+0620-064A or U+0671-06D3
-- (Arabic letters), leaving out U+00D7, U+00F7 and the tatweel U+0640; every other character (separators, dashes, maqaf, slash, zero-width or no-break space, niqqud,
-- harakat, other scripts) is removed and so joins the run, the safe side. Then a run of 7 or more digits is a phone (the
-- 7-digit rule of app.signature_scrub). Such a name is not sent. = holdsPhone() in src/features/notify-emails/email.ts
-- (shared cases in tests/unit/fixtures/notify-email-phones.json).
create or replace function app.notify_email_has_phone(p_text text) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(
    regexp_replace(normalize(p_text, nfkc),
                   '[^A-Za-z0-9'
                     || chr(192) || '-' || chr(214) || chr(216) || '-' || chr(246) || chr(248) || '-' || chr(591)
                     || chr(1488) || '-' || chr(1514)
                     || chr(1568) || '-' || chr(1599) || chr(1601) || '-' || chr(1610)
                     || chr(1632) || '-' || chr(1641)
                     || chr(1649) || '-' || chr(1747)
                     || chr(1776) || '-' || chr(1785) || ']', '', 'g')
      ~ ('[0-9' || chr(1632) || '-' || chr(1641) || chr(1776) || '-' || chr(1785) || ']{7,}'),
    false)
$$;
revoke all on function app.notify_email_has_phone(text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The queue: one job for a new notification of the three kinds (AFTER INSERT on public.notifications)
-- ----------------------------------------------------------------------------
create or replace function app.notify_email_queue() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_limits record;
  v_at timestamptz;
  v_job uuid;
begin
  if not (new.type = any (app.notify_email_kinds())) or new.entity_id is null
     or new.entity_type is null or new.entity_type not in ('lead', 'contact', 'company', 'deal', 'task')
     or (new.type = 'assigned' and new.entity_type <> 'task')
     or (new.type = 'lead_new' and new.entity_type <> 'lead') then
    return null;
  end if;
  begin
    -- a notice the person caused, or one made inside a support session, is never emailed
    if auth.uid() is not distinct from new.user_id
       or (auth.uid() is not null and app.support_session(new.organization_id)) then
      return null;
    end if;
    -- no worker sends this kind (no email provider): queue nothing
    if not exists (select 1 from app.job_kind_seen s
                    where s.kind = 'notify.email' and s.last_claimed_at > now() - interval '1 day') then
      return null;
    end if;
    -- the person's own switch for this kind in this business, while an active member of an open business
    if not exists (select 1 from public.digest_settings d
                     join public.memberships m on m.organization_id = d.organization_id and m.user_id = d.user_id and m.status = 'active'
                     join public.organizations o on o.id = d.organization_id
                    where d.organization_id = new.organization_id and d.user_id = new.user_id
                      and new.type = any (d.notify_email_kinds)
                      and o.deleted_at is null and o.status not in ('suspended', 'cancelled')) then
      return null;
    end if;
    if app.org_deletion_pending(new.organization_id) then
      return null;
    end if;
    -- owner (844) א: a new lead is emailed only to the lead's own owner (never an unowned lead offered to take, never a
    -- colleague's lead), judged before the caps so such notices never use them
    if new.type = 'lead_new'
       and not exists (select 1 from public.leads l
                        where l.organization_id = new.organization_id and l.id = new.entity_id
                          and l.owner_id = new.user_id and l.deleted_at is null) then
      return null;
    end if;
    select * into v_limits from app.notify_email_limits();
    if (select count(*) from app.notify_email_sends x
         where x.user_id = new.user_id and x.queued_at > now() - interval '1 hour') >= v_limits.per_person_hour
       or (select count(*) from app.notify_email_sends x
            where x.user_id = new.user_id and x.queued_at > now() - interval '1 day') >= v_limits.per_person_day
       or (select count(*) from app.notify_email_sends x
            where x.organization_id = new.organization_id and x.queued_at > now() - interval '1 day') >= v_limits.per_business_day then
      return null;
    end if;
    insert into app.notify_email_sends (notification_id, organization_id, user_id, kind)
    values (new.id, new.organization_id, new.user_id, new.type)
    on conflict do nothing;
    if not found then
      return null;
    end if;
    -- quiet hours (owner (843) ב): the email waits for the window's end, except the urgent kinds the phone push never holds
    -- either (app.quiet_hours_exempt_kinds(): lead_new goes at once), so the two stay in step
    v_at := case when new.type = any (app.quiet_hours_exempt_kinds()) then now()
                 else coalesce(app.notify_email_quiet_end(new.user_id, new.organization_id, now()), now()) end;
    v_job := app.enqueue_job(new.organization_id, 'notify.email',
               jsonb_build_object('notification_id', new.id::text, 'user_id', new.user_id::text), v_at);
    update app.notify_email_sends x set job_id = v_job where x.notification_id = new.id;
  exception
    when deadlock_detected or serialization_failure or lock_not_available then
      raise;
    when others then
      raise warning 'notification email not queued (%): %', new.organization_id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.notify_email_queue() from public, anon, authenticated, service_role;

create or replace trigger notifications_zz_notify_email after insert on public.notifications
  for each row execute function app.notify_email_queue();

-- ----------------------------------------------------------------------------
-- The composer (service_role, the live lease only)
-- ----------------------------------------------------------------------------
create or replace function public.notify_email_compose(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_n public.notifications;
  v_org public.organizations;
  v_user uuid;
  v_owner uuid;
  v_team uuid;
  v_creator uuid;
  v_quiet_end timestamptz;
  v_name text;
  v_clean text;
  v_found boolean := false;
  v_segment text;
  v_email text;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'notify.email' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('notify.email', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  v_user := (v_job.payload ->> 'user_id')::uuid;
  if not exists (select 1 from app.notify_email_sends x
                  where x.notification_id = (v_job.payload ->> 'notification_id')::uuid and x.user_id = v_user
                    and x.organization_id = v_job.organization_id and x.job_id = v_job.id) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  select * into v_n from public.notifications n
   where n.id = (v_job.payload ->> 'notification_id')::uuid and n.organization_id = v_job.organization_id and n.user_id = v_user;
  if v_n.id is null or not (v_n.type = any (app.notify_email_kinds())) or v_n.entity_id is null then
    return jsonb_build_object('refused', 'gone');
  end if;
  -- seen in the bell already: no email
  if v_n.read_at is not null then
    return jsonb_build_object('refused', 'read');
  end if;
  select * into v_org from public.organizations o where o.id = v_job.organization_id;
  if v_org.id is null or v_org.deleted_at is not null or v_org.status in ('suspended', 'cancelled')
     or app.org_deletion_pending(v_org.id) then
    return jsonb_build_object('refused', 'business_closed');
  end if;
  if not exists (select 1 from public.memberships m
                  where m.organization_id = v_org.id and m.user_id = v_user and m.status = 'active') then
    return jsonb_build_object('refused', 'not_member');
  end if;
  if not exists (select 1 from public.digest_settings d
                  where d.organization_id = v_org.id and d.user_id = v_user and v_n.type = any (d.notify_email_kinds)) then
    return jsonb_build_object('refused', 'switch_off');
  end if;
  -- owner (843) ב: inside the person's quiet hours (set after the job was queued) a mention or assigned-task email is handed
  -- back uncounted for the window's end, as job_message_may_send hands back a message outside sending hours; never for a
  -- kind the push does not hold (lead_new)
  if not (v_n.type = any (app.quiet_hours_exempt_kinds())) then
    v_quiet_end := app.notify_email_quiet_end(v_user, v_org.id, now());
    if v_quiet_end is not null then
      update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                            next_run_at = v_quiet_end, last_error = 'waiting:quiet_hours'
       where j.id = v_job.id;
      return jsonb_build_object('waiting', 'quiet_hours');
    end if;
  end if;
  -- the record: live, of this business, and the person still reads it
  if v_n.entity_type = 'lead' then
    select l.owner_id, l.team_id, l.created_by, l.full_name, true into v_owner, v_team, v_creator, v_name, v_found
      from public.leads l where l.organization_id = v_org.id and l.id = v_n.entity_id and l.deleted_at is null;
    v_segment := 'leads/' || v_n.entity_id::text;
  elsif v_n.entity_type = 'contact' then
    select c.owner_id, c.team_id, c.created_by, c.full_name, true into v_owner, v_team, v_creator, v_name, v_found
      from public.contacts c where c.organization_id = v_org.id and c.id = v_n.entity_id and c.deleted_at is null;
    v_segment := 'contacts/' || v_n.entity_id::text;
  elsif v_n.entity_type = 'company' then
    select c.owner_id, c.team_id, c.created_by, c.name, true into v_owner, v_team, v_creator, v_name, v_found
      from public.companies c where c.organization_id = v_org.id and c.id = v_n.entity_id and c.deleted_at is null;
    v_segment := 'companies/' || v_n.entity_id::text;
  elsif v_n.entity_type = 'deal' then
    select d.owner_id, d.team_id, d.created_by, d.name, true into v_owner, v_team, v_creator, v_name, v_found
      from public.deals d where d.organization_id = v_org.id and d.id = v_n.entity_id and d.deleted_at is null;
    v_segment := 'deals/' || v_n.entity_id::text;
  elsif v_n.entity_type = 'task' then
    select t.owner_id, t.team_id, t.created_by, t.title, true into v_owner, v_team, v_creator, v_name, v_found
      from public.tasks t where t.organization_id = v_org.id and t.id = v_n.entity_id and t.deleted_at is null;
    v_segment := 'tasks';
  end if;
  if not coalesce(v_found, false) then
    return jsonb_build_object('refused', 'record_gone');
  end if;
  -- owner (844) א: a new lead's email only while the person still owns it (taken by someone else or reassigned = no email)
  if v_n.type = 'lead_new' and v_owner is distinct from v_user then
    return jsonb_build_object('refused', 'not_owner');
  end if;
  if not app.user_can_read_record(v_org.id, v_user, v_owner, v_team)
     or not app.user_role_scope_covers(v_org.id, v_user, v_n.entity_type, 'view', v_owner, v_team, v_creator) then
    return jsonb_build_object('refused', 'cannot_read');
  end if;
  select u.email into v_email from auth.users u where u.id = v_user;
  if not app.email_address_ok(v_email) then
    return jsonb_build_object('refused', 'no_address');
  end if;
  -- owner (849) ב: the record's name (the customer's, or the task's title) by WEB-05's name rule, judged now at send time;
  -- in a business with PRV-05 sensitive mode on the email is generic: no name
  v_clean := nullif(app.signup_business_name(v_name), 'העסק');
  -- the phone rule on the raw value and again on the cleaned one that would be sent
  if coalesce(app.org_sensitive_mode(v_org.id), false) or app.notify_email_has_phone(v_name)
     or app.notify_email_has_phone(v_clean) then
    v_name := null;
  else
    v_name := v_clean;
  end if;
  update app.notify_email_sends x set composed_at = now() where x.notification_id = v_n.id;
  return jsonb_build_object(
    'to', v_email,
    'business_name', app.signup_business_name(v_org.name),
    'kind', v_n.type,
    'record_type', v_n.entity_type,
    'record_name', v_name,
    'link_path', '/o/' || v_org.id::text || '/' || v_segment);
end;
$$;
revoke all on function public.notify_email_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.notify_email_compose(uuid, uuid) to service_role;

notify pgrst, 'reload schema';

-- Retention (021620): app.notify_email_sends.job_id names a queue job, so it joins THE list of reference columns
-- (021620's body plus that row; index notify_email_sends_job_idx above); the nightly purge then never removes a job it names.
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
    ('public.messages', 'job_id'),
    ('public.recurring_charges', 'job_id'),
    ('public.webhook_deliveries', 'job_id'),
    -- not named *job_id*: WhatsApp wallet charges and refunds name their job here (app.whatsapp_balance_charge(.., p_job))
    ('app.whatsapp_balance_movements', 'ref_id')
$$;
revoke all on function app.job_reference_columns() from public, anon, authenticated, service_role;
