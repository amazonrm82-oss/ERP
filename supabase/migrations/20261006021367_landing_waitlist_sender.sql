-- =============================================================================
-- LND-13: the one email to the landing page's "notify me" list (OPS-04 job kind waitlist.send)
-- =============================================================================
-- Owner (491) א: when a plan moves from coming_soon to available, every address left for it on the landing page
-- (app.landing_waitlist, LND-13, migration 021250) gets exactly ONE email with an unsubscribe link, and its row is removed
-- after it is sent. This is THE FUTURE SENDER of CLAUDE.md hard rule 5's LND-13 line, under that line's conditions and answer
-- (55)'s: ids only in the queue, the worker's functions pinned by md5 (test 284), its own "In use" line.
--
-- The lead's design:
-- * app.jobs.organization_id may be null for this kind ONLY (a landing address belongs to no business): the column loses its
--   not null and constraint jobs_business_shape holds (kind = 'waitlist.send') = (organization_id is null), so every other kind
--   still names its business and this kind never does. The foreign key takes a null. Every reader of the column either filters
--   on a kind of its own, names one business (`= <org>`, which a null never meets) or groups the queue (claim_jobs), which
--   never sees this kind: app.job_channel_asked (021151's rule, read only by public.claim_jobs) answers false for it, so
--   claim_jobs never claims, kills or counts a waitlist job; the four pinned queue functions are unchanged.
-- * app.queue_landing_waitlist_emails() (pg_cron crm-landing-waitlist-emails, every 10 minutes): only while a worker asked for
--   the kind in the last day (app.job_kind_seen), only rows of a plan that is `available` now, with consent and a known
--   wording, never queued before (server-only queued_at: a row is queued once, whatever happens to its job), caps through
--   app.landing_waitlist_send_limits() (500 an hour, 200 a run; a transaction may only lower them).
-- * public.waitlist_claim_jobs(limit, lease) (service_role): the queue's claim for this kind only (stamps app.job_kind_seen,
--   a lease like claim_jobs', a lease that ran out on the last try ends the job dead). The finish is the existing
--   public.finish_job (id and lease only; its message lines are for message.send).
-- * public.waitlist_job_compose(job, lease) (service_role, the live lease): re-checks the row (this job's, not sent, not
--   unsubscribed, not ended), the plan (still available), the consent and its wording, a plain address; answers
--   {to, plan_key, plan_name, unsubscribe_token} or {refused}; the stop token is made once per row (its SHA-256 is what the
--   link is checked against; the plain form is kept only until the row is sent or ended, so a retry sends the same link).
--   A plan that is no longer available hands the row back to the queue (not sent, so it may be queued once more later); any
--   other refusal ends the row.
-- * public.waitlist_job_sent(job, lease, sent, code) (service_role, the live lease): sent_at only after the provider answered
--   sent; a final failure ends the row (ended_at, a code). Either way the plain stop token is cleared.
-- * public.landing_waitlist_stop(token, ip_hash, stop) (service_role): the unsubscribe link /f/waitlist-stop/<token> (a page
--   that only reads) and its POST route; answers listed | removed and the plan's public name only; 60 calls per sender
--   (keyed IP hash scope `waitlist`, 4,096 buckets, only the bucket kept) and 30 per link in 10 minutes.
-- * Removal: the only delete lives in the next migration (pasted by hand: the connector stops on a delete statement),
--   app.landing_waitlist_remove_done(), called by app.run_landing_waitlist_cleanup() (pg_cron crm-landing-waitlist-cleanup,
--   hourly), a no-op for the delete until that file is pasted; it also ends rows whose job ended without a send and clears
--   their plain stop token. Until it is pasted a sent or unsubscribed row is never queued again, and 021251's 12-month purge
--   still applies.
-- * The platform reads (021250's public.platform_landing_waitlist_counts and public.platform_landing_waitlist) leave out
--   rows that were sent, unsubscribed or ended (review): an address taken off the list is never shown again, even before it
--   is removed; the counts keep their shape (waiting rows per plan).
-- * app.job_kinds() (021354's list) gains 'waitlist.send'; app.job_payload_ok() (021354's body, one more branch) takes exactly
--   {waitlist_id}.
-- Every statement is safe to run twice. No statement removes a row; no drop statement.

-- ----------------------------------------------------------------------------
-- The kind
-- ----------------------------------------------------------------------------
create or replace function app.job_kinds() returns text[]
language sql immutable
set search_path = ''
as $$ select array['message.send', 'import.run', 'export.run', 'digest.send', 'report.send', 'invite.send', 'invoice.issue',
                   'payment_link.create', 'payment_link.refund', 'signup.send', 'billing.charge',
                   'documents.pull', 'documents.import', 'waitlist.send']::text[] $$;
revoke all on function app.job_kinds() from public, anon, authenticated;

insert into app.job_kind_seen (kind) select k from unnest(app.job_kinds()) k on conflict (kind) do nothing;

-- 021354's body, plus waitlist.send (owner (491) א): exactly {waitlist_id}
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
                               'collection_document_id', 'review_request_id', 'quote_id', 'document_id'))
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
      and (not (p_payload ? 'deal_id') or (p_payload ->> 'channel') in ('email', 'sms'))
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
      and (not (p_payload ? 'sent_by_user_id') or (p_payload ->> 'channel') = 'sms')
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
    else false
  end
$function$;
revoke all on function app.job_payload_ok(text, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The queue: a waitlist job names no business, and only a waitlist job may do so
-- ----------------------------------------------------------------------------
alter table app.jobs alter column organization_id drop not null;
alter table app.jobs drop constraint if exists jobs_business_shape;
alter table app.jobs add constraint jobs_business_shape check ((kind = 'waitlist.send') = (organization_id is null));
create index if not exists jobs_waitlist_due_idx on app.jobs (next_run_at, id) where kind = 'waitlist.send';

-- 021151's rule (read only by public.claim_jobs), plus: never a waitlist job. claim_jobs therefore never claims, kills or
-- groups one (it has no business to be fair by); public.waitlist_claim_jobs is that kind's only claim.
create or replace function app.job_channel_asked(p_kind text, p_payload jsonb, p_channels text[]) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_kind is distinct from 'waitlist.send'
     and (p_channels is null or p_kind <> 'message.send' or coalesce((p_payload ->> 'channel') = any (p_channels), false))
$$;
revoke all on function app.job_channel_asked(text, jsonb, text[]) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- What the sender keeps on a landing address (server only: the table has no grants)
-- ----------------------------------------------------------------------------
-- queued_at: queued once (never again, whatever happens to its job; only a plan that closed again hands it back unsent);
-- job_id: its job; sent_at: the provider answered sent; unsubscribed_at: the stop link was used; ended_at / ended_reason:
-- never sent and never queued again (a final refusal or failure, or a job that ended without a send); the stop token's
-- SHA-256, and its plain form only until the row is sent or ended (so every try of the job sends the same link); the
-- link's own 10-minute call window.
alter table app.landing_waitlist add column if not exists queued_at timestamptz;
alter table app.landing_waitlist add column if not exists job_id uuid;
alter table app.landing_waitlist add column if not exists sent_at timestamptz;
alter table app.landing_waitlist add column if not exists unsubscribed_at timestamptz;
alter table app.landing_waitlist add column if not exists ended_at timestamptz;
alter table app.landing_waitlist add column if not exists ended_reason text;
alter table app.landing_waitlist add column if not exists stop_token_hash text;
alter table app.landing_waitlist add column if not exists stop_token_plain text;
alter table app.landing_waitlist add column if not exists stop_window_started_at timestamptz;
alter table app.landing_waitlist add column if not exists stop_window_count integer not null default 0;
alter table app.landing_waitlist drop constraint if exists landing_waitlist_send_shape;
alter table app.landing_waitlist add constraint landing_waitlist_send_shape check (
  (ended_reason is null or ended_reason ~ '^[a-z0-9_]{1,40}$')
  and ((ended_at is null) = (ended_reason is null))
  and (stop_token_hash is null or stop_token_hash ~ '^[0-9a-f]{64}$')
  and (stop_token_plain is null or (stop_token_plain ~ '^[A-Za-z0-9_-]{64}$' and stop_token_hash is not null))
  and (job_id is null or queued_at is not null)
  and (sent_at is null or queued_at is not null)
  and stop_window_count >= 0);
create unique index if not exists landing_waitlist_stop_token_idx on app.landing_waitlist (stop_token_hash) where stop_token_hash is not null;
create index if not exists landing_waitlist_unqueued_idx on app.landing_waitlist (plan_key, created_at) where queued_at is null;
create index if not exists landing_waitlist_queued_idx on app.landing_waitlist (queued_at) where queued_at is not null;
create index if not exists landing_waitlist_job_idx on app.landing_waitlist (job_id) where job_id is not null;

-- the stop link's per-sender counter: only a bucket number of the keyed hash (scope waitlist), no address
create table if not exists app.landing_waitlist_stop_counts (
  bucket       integer primary key check (bucket between 0 and 4095),
  window_start timestamptz not null default now(),
  hits         integer not null default 0
);
alter table app.landing_waitlist_stop_counts enable row level security;
revoke all on app.landing_waitlist_stop_counts from public, anon, authenticated, service_role;

-- the caps: emails queued an hour, and a run (a transaction-local setting may only lower a cap; the cron sets none)
create or replace function app.landing_waitlist_send_limits(out per_hour integer, out per_run integer)
language sql stable
set search_path = ''
as $$
  select least(500, greatest(1, coalesce(nullif(current_setting('app.landing_waitlist_send_per_hour', true), '')::integer, 500))),
         least(200, greatest(1, coalesce(nullif(current_setting('app.landing_waitlist_send_per_run', true), '')::integer, 200)))
$$;
revoke all on function app.landing_waitlist_send_limits() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The cron: one job per address of a plan that is available now
-- ----------------------------------------------------------------------------
-- Returns how many jobs were queued.
create or replace function app.queue_landing_waitlist_emails(p_limit integer default null) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_limits record;
  v_limit integer;
  v_row record;
  v_job uuid;
  v_queued integer := 0;
begin
  -- no worker sends this kind yet: queue nothing (a job nobody claims would only wait)
  if not exists (select 1 from app.job_kind_seen s
                  where s.kind = 'waitlist.send' and s.last_claimed_at > now() - interval '1 day') then
    return 0;
  end if;
  -- one run at a time, so two runs never both pass the hour's cap
  if not pg_try_advisory_xact_lock(hashtextextended('landing_waitlist_queue', 0)) then
    return 0;
  end if;
  select * into v_limits from app.landing_waitlist_send_limits();
  v_limit := least(greatest(coalesce(p_limit, v_limits.per_run), 0), v_limits.per_run,
                   -- review: the jobs made in the last hour (a removed row leaves its job behind), or the rows queued in it,
                   -- whichever is larger
                   greatest(v_limits.per_hour - greatest(
                              (select count(*)::integer from app.jobs j
                                where j.kind = 'waitlist.send' and j.created_at > now() - interval '1 hour'),
                              (select count(*)::integer from app.landing_waitlist w
                                where w.queued_at > now() - interval '1 hour')), 0));
  for v_row in
    select w.id
      from app.landing_waitlist w
      join public.plans p on p.key = w.plan_key and p.availability = 'available'
     where w.queued_at is null and w.sent_at is null and w.unsubscribed_at is null and w.ended_at is null
       and w.consent and app.landing_waitlist_wording_known(w.consent_wording_version)
     order by w.created_at, w.id
     limit v_limit
  loop
    begin
      v_job := gen_random_uuid();
      insert into app.jobs (id, organization_id, kind, payload, next_run_at)
      values (v_job, null, 'waitlist.send', jsonb_build_object('waitlist_id', v_row.id::text), now());
      update app.landing_waitlist w set queued_at = now(), job_id = v_job
       where w.id = v_row.id and w.queued_at is null;
      if not found then
        -- queued by someone else meanwhile: the job goes with this block
        raise exception 'landing address queued already';
      end if;
      v_queued := v_queued + 1;
    exception when others then
      raise warning 'landing waitlist email not queued (%): %', v_row.id, sqlstate;
    end;
  end loop;
  return v_queued;
end;
$$;
revoke all on function app.queue_landing_waitlist_emails(integer) from public, anon, authenticated, service_role;

-- Ends every queued row whose job ended without a send (done without sent_at, dead, refused, or gone), clearing its plain
-- stop token; then the pasted app.landing_waitlist_remove_done() (next migration) removes sent, unsubscribed and ended rows.
-- Until that file is pasted it removes nothing. Returns how many rows were removed (0 without the pasted file).
create or replace function app.run_landing_waitlist_cleanup() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_removed integer := 0;
begin
  update app.landing_waitlist w
     set ended_at = now(), ended_reason = 'job_ended', stop_token_plain = null
   where w.queued_at is not null and w.sent_at is null and w.ended_at is null
     and not exists (select 1 from app.jobs j where j.id = w.job_id and j.status in ('queued', 'running', 'failed'));
  update app.landing_waitlist w
     set stop_token_plain = null
   where w.stop_token_plain is not null and (w.sent_at is not null or w.unsubscribed_at is not null or w.ended_at is not null);
  if to_regprocedure('app.landing_waitlist_remove_done()') is not null then
    execute 'select app.landing_waitlist_remove_done()' into v_removed;
  end if;
  return coalesce(v_removed, 0);
end;
$$;
revoke all on function app.run_landing_waitlist_cleanup() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-landing-waitlist-emails', '*/10 * * * *', 'select app.queue_landing_waitlist_emails();');
    perform cron.schedule('crm-landing-waitlist-cleanup', '23 * * * *', 'select app.run_landing_waitlist_cleanup();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The worker's three functions: service_role only, on the job's live lease
-- ----------------------------------------------------------------------------
-- The claim of this kind only (claim_jobs never takes it): a lease of 30..900 seconds, oldest due first, skip locked, never
-- past the last try; a lease that ran out on the last try ends the job dead (the cleanup then ends its row). Stamps
-- app.job_kind_seen, so the cron queues while a worker asks. Answers [{id, lease, kind, payload, attempt}]: no business.
create or replace function public.waitlist_claim_jobs(p_limit integer default 10, p_lease_seconds integer default 120)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 10), 1), 50);
  v_lease interval := make_interval(secs => least(greatest(coalesce(p_lease_seconds, 120), 30), 900));
  v_result jsonb;
begin
  update app.job_kind_seen s set last_claimed_at = now()
   where s.kind in (select x.kind from app.job_kind_seen x
                     where x.kind = 'waitlist.send'
                       and (x.last_claimed_at is null or x.last_claimed_at < now() - interval '1 minute')
                     for update skip locked);

  update app.jobs j
     set status = 'dead', lease_id = null, locked_until = null, finished_at = now(), last_error = 'lease expired'
   where j.id in (select x.id from app.jobs x
                   where x.kind = 'waitlist.send' and x.status = 'running' and x.locked_until < now()
                     and x.attempts >= app.job_max_attempts()
                   for update skip locked);

  with picked as (
    select j.id
      from app.jobs j
     where j.kind = 'waitlist.send'
       and ((j.status in ('queued', 'failed') and j.next_run_at <= now())
            or (j.status = 'running' and j.locked_until < now()))
       and j.attempts < app.job_max_attempts()
     order by j.next_run_at, j.id
     limit v_limit
     for update skip locked
  ), claimed as (
    update app.jobs j
       set status = 'running', attempts = j.attempts + 1, lease_id = gen_random_uuid(),
           locked_until = now() + v_lease, started_at = now()
      from picked p
     where j.id = p.id
    returning j.id, j.lease_id, j.kind, j.payload, j.attempts, j.next_run_at
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'lease', c.lease_id, 'kind', c.kind, 'payload', c.payload, 'attempt', c.attempts)
           order by c.next_run_at, c.id), '[]'::jsonb)
    into v_result
    from claimed c;
  return v_result;
end;
$$;
revoke all on function public.waitlist_claim_jobs(integer, integer) from public, anon, authenticated;
grant execute on function public.waitlist_claim_jobs(integer, integer) to service_role;

-- Answers {refused: stale} on a lease that is not this job's live one, {refused: <code>} when nothing may be sent (the
-- worker ends the job, nothing sent): invalid (a payload, a business or a row that is not this job's), gone (the row was
-- removed), sent, unsubscribed, ended, not_available (the plan is no longer available: the row goes back to the queue,
-- unsent), no_consent (no consent, or a wording the landing page never showed), no_address. Every refusal but stale, invalid
-- and not_available ends the row. Else {to, plan_key, plan_name, unsubscribe_token}: the address, the plan's key and public
-- name, and the row's stop token (made once; only its SHA-256 is what the link is checked against). Nothing else.
create or replace function public.waitlist_job_compose(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_row app.landing_waitlist;
  v_plan public.plans;
  v_token text;
  v_code text;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'waitlist.send' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if v_job.organization_id is not null or not app.job_payload_ok('waitlist.send', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  select * into v_row from app.landing_waitlist w where w.id = (v_job.payload ->> 'waitlist_id')::uuid for update;
  if v_row.id is null then
    return jsonb_build_object('refused', 'gone');
  end if;
  if v_row.job_id is distinct from v_job.id then
    return jsonb_build_object('refused', 'invalid');
  end if;
  if v_row.sent_at is not null then
    return jsonb_build_object('refused', 'sent');
  end if;
  if v_row.unsubscribed_at is not null then
    v_code := 'unsubscribed';
  elsif v_row.ended_at is not null then
    return jsonb_build_object('refused', 'ended');
  end if;
  if v_code is null then
    select * into v_plan from public.plans p where p.key = v_row.plan_key;
    if v_plan.key is null or v_plan.availability is distinct from 'available' then
      -- the plan closed again before the email went: back to the queue, unsent (queued once more when it opens)
      update app.landing_waitlist w
         set queued_at = null, job_id = null, stop_token_hash = null, stop_token_plain = null
       where w.id = v_row.id;
      return jsonb_build_object('refused', 'not_available');
    end if;
    if not v_row.consent or not app.landing_waitlist_wording_known(v_row.consent_wording_version) then
      v_code := 'no_consent';
    elsif not app.email_address_ok(v_row.email) then
      v_code := 'no_address';
    end if;
  end if;
  if v_code is not null then
    update app.landing_waitlist w
       set ended_at = coalesce(w.ended_at, now()), ended_reason = coalesce(w.ended_reason, v_code), stop_token_plain = null
     where w.id = v_row.id;
    return jsonb_build_object('refused', v_code);
  end if;
  -- the stop token: made on the first try, the same on every later try of this job
  v_token := v_row.stop_token_plain;
  if v_token is null then
    v_token := translate(
      encode(decode(replace(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'), 'base64'),
      E'+/=\n', '-_');
    update app.landing_waitlist w
       set stop_token_hash = encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), stop_token_plain = v_token
     where w.id = v_row.id;
  end if;
  return jsonb_build_object('to', v_row.email, 'plan_key', v_plan.key, 'plan_name', v_plan.name_he, 'unsubscribe_token', v_token);
end;
$$;
revoke all on function public.waitlist_job_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.waitlist_job_compose(uuid, uuid) to service_role;

-- What the provider answered, on the live lease only: sent = true marks sent_at (only after the provider answered sent);
-- false (a final failure) ends the row with the provider's short code. Either way the plain stop token is cleared. Answers
-- 'sent', 'ended', 'stale' (not this job's live lease) or 'gone' (no row of this job).
create or replace function public.waitlist_job_sent(p_job uuid, p_lease uuid, p_sent boolean default true, p_code text default null)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_code text := lower(btrim(coalesce(p_code, '')));
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'waitlist.send' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return 'stale';
  end if;
  if v_code !~ '^[a-z0-9_]{1,40}$' then
    v_code := 'failed';
  end if;
  if coalesce(p_sent, false) then
    update app.landing_waitlist w set sent_at = coalesce(w.sent_at, now()), stop_token_plain = null
     where w.job_id = v_job.id and w.id = (v_job.payload ->> 'waitlist_id')::uuid;
    return case when found then 'sent' else 'gone' end;
  end if;
  update app.landing_waitlist w
     set ended_at = coalesce(w.ended_at, now()), ended_reason = coalesce(w.ended_reason, v_code), stop_token_plain = null
   where w.job_id = v_job.id and w.id = (v_job.payload ->> 'waitlist_id')::uuid and w.sent_at is null;
  return case when found then 'ended' else 'gone' end;
end;
$$;
revoke all on function public.waitlist_job_sent(uuid, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.waitlist_job_sent(uuid, uuid, boolean, text) to service_role;

-- ----------------------------------------------------------------------------
-- The unsubscribe link (hard rule 5's secret-link pattern): one definer function, service_role only
-- ----------------------------------------------------------------------------
-- p_stop = false (the page, which only reads) answers the state; true (the button or a mail program's one-click post)
-- removes the address from the list once (unsubscribed_at; the hourly cleanup removes the row). Answers {status: listed |
-- removed, plan: <the plan's public name>}, {status: not_found} (an unknown token, or a row already removed) or
-- {rate_limited: true}: 60 calls per sender (the keyed IP hash, only one of 4,096 bucket numbers kept; no hash = not counted
-- by sender) across every link, then 30 per link, in 10 minutes. Never the address.
create or replace function public.landing_waitlist_stop(p_token text, p_ip_hash text default null, p_stop boolean default false)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row app.landing_waitlist;
  v_bucket integer;
  v_hits integer;
  v_count integer;
  v_plan text;
begin
  if coalesce(p_token, '') !~ '^[A-Za-z0-9_-]{64}$' then
    return jsonb_build_object('status', 'not_found');
  end if;
  if p_ip_hash is not null and p_ip_hash ~ '^[0-9a-f]{64}$' then
    v_bucket := ((hashtextextended('waitlist-stop:' || p_ip_hash, 0) % 4096) + 4096) % 4096;
    insert into app.landing_waitlist_stop_counts as c (bucket, window_start, hits) values (v_bucket, now(), 1)
    on conflict (bucket) do update
      set window_start = case when c.window_start > now() - interval '10 minutes' then c.window_start else now() end,
          hits = case when c.window_start > now() - interval '10 minutes' then c.hits + 1 else 1 end
    returning c.hits into v_hits;
    if v_hits > 60 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;
  select * into v_row from app.landing_waitlist w
   where w.stop_token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
   for update;
  if v_row.id is null then
    return jsonb_build_object('status', 'not_found');
  end if;
  update app.landing_waitlist w
     set stop_window_started_at = case when w.stop_window_started_at > now() - interval '10 minutes' then w.stop_window_started_at else now() end,
         stop_window_count = case when w.stop_window_started_at > now() - interval '10 minutes' then w.stop_window_count + 1 else 1 end
   where w.id = v_row.id
  returning w.stop_window_count into v_count;
  if v_count > 30 then
    return jsonb_build_object('rate_limited', true);
  end if;
  select p.name_he into v_plan from public.plans p where p.key = v_row.plan_key;
  if v_row.unsubscribed_at is not null then
    return jsonb_build_object('status', 'removed', 'plan', coalesce(v_plan, ''));
  end if;
  if not coalesce(p_stop, false) then
    return jsonb_build_object('status', 'listed', 'plan', coalesce(v_plan, ''));
  end if;
  update app.landing_waitlist w set unsubscribed_at = now(), stop_token_plain = null where w.id = v_row.id;
  return jsonb_build_object('status', 'removed', 'plan', coalesce(v_plan, ''));
end;
$$;
revoke all on function public.landing_waitlist_stop(text, text, boolean) from public, anon, authenticated;
grant execute on function public.landing_waitlist_stop(text, text, boolean) to service_role;

-- ----------------------------------------------------------------------------
-- The platform reads (021250's bodies): only rows still waiting for their email
-- ----------------------------------------------------------------------------
-- how many addresses wait per plan (any platform role; counts only); sent, unsubscribed and ended rows are left out
create or replace function public.platform_landing_waitlist_counts() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  return coalesce((
    select jsonb_object_agg(w.plan_key, w.n)
      from (select plan_key, count(*) as n from app.landing_waitlist
             where sent_at is null and unsubscribed_at is null and ended_at is null
             group by plan_key) w), '{}'::jsonb);
end;
$$;
revoke all on function public.platform_landing_waitlist_counts() from public, anon, authenticated, service_role;
grant execute on function public.platform_landing_waitlist_counts() to authenticated;

-- the addresses of one plan still waiting for their email, for the platform owner only; every read is logged (plan and
-- count, no address); an address that was sent, unsubscribed or ended is never answered
create or replace function public.platform_landing_waitlist(p_plan text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_rows jsonb;
begin
  perform app.require_platform(array[]::text[]);
  select coalesce(jsonb_agg(jsonb_build_object('email', w.email, 'consent_wording_version', w.consent_wording_version,
                                               'created_at', w.created_at) order by w.created_at), '[]'::jsonb)
    into v_rows
    from app.landing_waitlist w
   where w.plan_key = p_plan
     and w.sent_at is null and w.unsubscribed_at is null and w.ended_at is null;
  perform app.log_platform('landing_waitlist.read', null, jsonb_build_object('plan', p_plan, 'count', jsonb_array_length(v_rows)));
  return v_rows;
end;
$$;
revoke all on function public.platform_landing_waitlist(text) from public, anon, authenticated, service_role;
grant execute on function public.platform_landing_waitlist(text) to authenticated;

-- Review (lead): the hour cap counts this kind's jobs of the last hour; an index keeps that read small as finished jobs accumulate
create index if not exists jobs_waitlist_created_idx on app.jobs (created_at) where kind = 'waitlist.send';
