-- =============================================================================
-- 021384 BIL-09 (owner, 25 November 2026, answer (511) א): an email to the business's owners when a charge fails
-- =============================================================================
-- Until now a failed charge of Mexuz's own billing was told in the bell only (app.billing_charge_end /
-- app.billing_renewal_failed, unchanged). Owner (511) א: also an email to every active owner of the business, on each failed
-- try. A SERVICE email (no marketing, no unsubscribe header), under answer (55)'s conditions (hard rule 5, OPS-04): one new job
-- kind, the owner approved it on 25 November 2026; it needs its own "In use" line.
--
-- * app.job_kinds() (021367's list) gains 'billing.notice'; app.job_payload_ok() (021367's body, one more branch) takes
--   exactly {request_id, user_id, kind}: the failed billing request, the owner it goes to and which text (charge_failed: a
--   charge the owner asked for; renewal_failed: a renewal try that will be tried again; renewal_final: the third counted try,
--   after which the business is read-only). Never an address, an amount or a text in the queue.
-- * app.billing_notice_sends (RLS on, no grants; cascades with the business): one row per request and owner (once ever),
--   with its job and when the composer answered.
-- * app.queue_billing_notices() (pg_cron 'crm-billing-notices', every 10 minutes): only while a worker asked for the kind in
--   the last day (no email provider = nothing queued). A sweep, so billing's pinned record path is not touched: a charge
--   request that ended in the last 2 days as the CUSTOMER's failure (app.billing_try_counts: never a failure on Mexuz's side,
--   never a charge refused before the provider because the subscription, the business or the requester changed): status
--   'failed', or a renewal try staff closed as not charged ('released', owner (462) ב). One job per active owner (role owner,
--   status active) of a business that is not deleted and has no ADM-03 deletion pending. Caps (app.billing_notice_limits; a
--   transaction may only lower them): 10 a business in 24 hours, 5 a person in 24 hours, 500 a run; one run at a time.
-- * public.billing_notice_compose(job, lease) (service_role, the live lease only): re-checks the queued row is this job's,
--   the request is still a customer's failed try of that business, no later paid charge settled it ('paid_since': for a
--   renewal email a renewal of the same cycle or a purchase, never a pack, seats or an upgrade; for charge_failed the same
--   purpose), renewal_final only while billing's read-only closure stands
--   (app.billing_unpaid_read_only_since, 021383: 'not_read_only'), the business is not deleted and has no deletion pending,
--   the person is still its active owner with a plain sign-in address, and answers ONLY {to, first_name, business_name,
--   kind, amount_agorot, day} or {refused}; a refusal is final, nothing is sent. Never a card detail, a token, a provider id
--   or an error code. The first name and the business name go through WEB-05's rules (app.signup_first_name /
--   app.signup_business_name).
-- * The text is fixed in TypeScript (src/features/billing-notices/email.ts, DRAFT wording `billing-notice-draft-1`), from
--   "מקסוז" <RESEND_FROM>, no reply-to and no unsubscribe header, the support phone in the footer.
-- No line drops anything, no row is deleted, nothing is granted to anon. Safe to run twice.

create or replace function app.job_kinds() returns text[]
language sql immutable
set search_path = ''
as $$ select array['message.send', 'import.run', 'export.run', 'digest.send', 'report.send', 'invite.send', 'invoice.issue',
                   'payment_link.create', 'payment_link.refund', 'signup.send', 'billing.charge',
                   'documents.pull', 'documents.import', 'waitlist.send', 'billing.notice']::text[] $$;
revoke all on function app.job_kinds() from public, anon, authenticated;

insert into app.job_kind_seen (kind) select k from unnest(app.job_kinds()) k on conflict (kind) do nothing;

-- 021367's body, plus billing.notice (owner (511) א): exactly {request_id, user_id, kind}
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
    else false
  end
$function$;
revoke all on function app.job_payload_ok(text, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Once per request and owner (schema app: RLS on, no grants; cascades with the business)
-- ----------------------------------------------------------------------------
create table if not exists app.billing_notice_sends (
  request_id      uuid not null,
  user_id         uuid not null,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  kind            text not null check (kind in ('charge_failed', 'renewal_failed', 'renewal_final')),
  queued_at       timestamptz not null default now(),
  job_id          uuid,
  composed_at     timestamptz,
  primary key (request_id, user_id)
);
create index if not exists billing_notice_sends_org_idx on app.billing_notice_sends (organization_id, queued_at);
create index if not exists billing_notice_sends_user_idx on app.billing_notice_sends (user_id, queued_at);
create index if not exists billing_notice_sends_job_idx on app.billing_notice_sends (job_id);
alter table app.billing_notice_sends enable row level security;
revoke all on app.billing_notice_sends from public, anon, authenticated, service_role;

-- the sweep reads the charges that ended as failed (or released) lately, by the moment the try ended: a released try by
-- when staff closed it, as the renewal queue dates it (app.billing_notice_ended_at); this index matches the sweep's
-- predicate, so no run reads the whole table
create or replace function app.billing_notice_ended_at(p_closed timestamptz, p_finished timestamptz, p_created timestamptz)
returns timestamptz
language sql immutable
set search_path = ''
as $$ select coalesce(p_closed, p_finished, p_created) $$;
revoke all on function app.billing_notice_ended_at(timestamptz, timestamptz, timestamptz) from public, anon, authenticated, service_role;
create index if not exists billing_requests_notice_ended_idx
  on app.billing_requests (app.billing_notice_ended_at(closed_at, finished_at, created_at))
  where kind = 'charge' and status in ('failed', 'released');

-- the caps: emails a business in 24 hours, a person in 24 hours, queued a run (a transaction-local setting may only lower a
-- cap, never raise it; the cron sets none)
create or replace function app.billing_notice_limits(out per_business_day integer, out per_person_day integer, out per_run integer)
language sql stable
set search_path = ''
as $$
  select least(10, greatest(1, coalesce(nullif(current_setting('app.billing_notice_per_business_day', true), '')::integer, 10))),
         least(5, greatest(1, coalesce(nullif(current_setting('app.billing_notice_per_person_day', true), '')::integer, 5))),
         least(500, greatest(1, coalesce(nullif(current_setting('app.billing_notice_per_run', true), '')::integer, 500)))
$$;
revoke all on function app.billing_notice_limits() from public, anon, authenticated, service_role;

-- Which email a billing request's end calls for, or null: only the customer's failed try (app.billing_try_counts: never a
-- failure on our side, never a charge refused before the provider because something changed). A charge staff closed as not
-- charged ('released') is a failed try only for a renewal (owner (462) ב). A renewal's third counted try of its cycle is the
-- one after which the business is read-only (owner (458) ב).
create or replace function app.billing_notice_kind(p_req app.billing_requests) returns text
language sql stable security definer
set search_path = ''
as $$
  select case
    when p_req.id is null or p_req.kind <> 'charge' or p_req.status not in ('failed', 'released')
         or not app.billing_try_counts(p_req.status, p_req.error_code)
         or (p_req.status = 'released' and p_req.purpose <> 'renewal') then null
    when p_req.purpose <> 'renewal' then 'charge_failed'
    when (select count(*) from app.billing_requests r
           where r.organization_id = p_req.organization_id and r.purpose = 'renewal'
             and r.period_start = p_req.period_start and app.billing_try_counts(r.status, r.error_code)
             and (r.created_at, r.id) <= (p_req.created_at, p_req.id)) >= 3 then 'renewal_final'
    else 'renewal_failed'
  end
$$;
revoke all on function app.billing_notice_kind(app.billing_requests) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The sweep (pg_cron 'crm-billing-notices', every 10 minutes)
-- ----------------------------------------------------------------------------
create or replace function app.queue_billing_notices(p_limit integer default null, p_now timestamptz default null)
returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_limits record;
  v_limit integer;
  v_row record;
  v_job uuid;
  v_queued integer := 0;
begin
  -- no worker sends this kind (no email provider): queue nothing
  if not exists (select 1 from app.job_kind_seen s
                  where s.kind = 'billing.notice' and s.last_claimed_at > now() - interval '1 day') then
    return 0;
  end if;
  -- one run at a time, so two runs never both pass a cap
  if not pg_try_advisory_xact_lock(hashtextextended('billing_notice_queue', 0)) then
    return 0;
  end if;
  select * into v_limits from app.billing_notice_limits();
  v_limit := least(greatest(coalesce(p_limit, v_limits.per_run), 0), v_limits.per_run);

  for v_row in
    select r.id as request_id, r.organization_id, m.user_id, app.billing_notice_kind(r) as kind
      from app.billing_requests r
      join public.organizations o on o.id = r.organization_id and o.deleted_at is null
      join public.memberships m on m.organization_id = r.organization_id and m.role = 'owner' and m.status = 'active'
     where r.kind = 'charge' and r.status in ('failed', 'released')
       and app.billing_notice_ended_at(r.closed_at, r.finished_at, r.created_at) > v_now - interval '2 days'
       and app.billing_notice_ended_at(r.closed_at, r.finished_at, r.created_at) <= v_now
       and not app.org_deletion_pending(r.organization_id)
       and not exists (select 1 from app.billing_notice_sends x where x.request_id = r.id and x.user_id = m.user_id)
     order by app.billing_notice_ended_at(r.closed_at, r.finished_at, r.created_at), r.id, m.user_id
  loop
    exit when v_queued >= v_limit;
    continue when v_row.kind is null;
    begin
      continue when (select count(*) from app.billing_notice_sends x
                      where x.organization_id = v_row.organization_id
                        and x.queued_at > v_now - interval '1 day') >= v_limits.per_business_day;
      continue when (select count(*) from app.billing_notice_sends x
                      where x.user_id = v_row.user_id and x.queued_at > v_now - interval '1 day') >= v_limits.per_person_day;
      insert into app.billing_notice_sends (request_id, user_id, organization_id, kind, queued_at)
      values (v_row.request_id, v_row.user_id, v_row.organization_id, v_row.kind, v_now)
      on conflict do nothing;
      continue when not found;
      v_job := app.enqueue_job(v_row.organization_id, 'billing.notice',
                 jsonb_build_object('request_id', v_row.request_id::text, 'user_id', v_row.user_id::text, 'kind', v_row.kind),
                 v_now);
      update app.billing_notice_sends x set job_id = v_job
       where x.request_id = v_row.request_id and x.user_id = v_row.user_id;
      v_queued := v_queued + 1;
    exception when others then
      raise warning 'billing notice not queued (%): %', v_row.organization_id, sqlstate;
    end;
  end loop;
  return v_queued;
end;
$$;
revoke all on function app.queue_billing_notices(integer, timestamptz) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-billing-notices', '*/10 * * * *', 'select app.queue_billing_notices();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The composer (service_role, the live lease only)
-- ----------------------------------------------------------------------------
create or replace function public.billing_notice_compose(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_req app.billing_requests;
  v_org public.organizations;
  v_request uuid;
  v_user uuid;
  v_kind text;
  v_email text;
  v_first text;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'billing.notice' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('billing.notice', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  v_request := (v_job.payload ->> 'request_id')::uuid;
  v_user := (v_job.payload ->> 'user_id')::uuid;
  v_kind := v_job.payload ->> 'kind';
  if not exists (select 1 from app.billing_notice_sends x
                  where x.request_id = v_request and x.user_id = v_user and x.organization_id = v_job.organization_id
                    and x.kind = v_kind and x.job_id = v_job.id) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  select * into v_req from app.billing_requests r where r.id = v_request and r.organization_id = v_job.organization_id;
  -- still the customer's failed try, and still the same text
  if v_req.id is null or app.billing_notice_kind(v_req) is distinct from v_kind then
    return jsonb_build_object('refused', 'changed');
  end if;
  -- review 1 (and its delta review): an email is old news once a later PAID charge settled what failed: for a renewal email
  -- a renewal of the same cycle or a purchase (the purchase that reopens the business), never an SMS pack, seats or an
  -- upgrade; for a charge the owner asked for, a later paid charge of the same purpose
  if exists (select 1 from app.billing_requests r
              where r.organization_id = v_req.organization_id and r.kind = 'charge' and r.status = 'paid'
                and (r.created_at, r.id) > (v_req.created_at, v_req.id)
                and case when v_kind = 'charge_failed' then r.purpose = v_req.purpose
                         else r.purpose = 'purchase'
                              or (r.purpose = 'renewal' and r.period_start = v_req.period_start) end) then
    return jsonb_build_object('refused', 'paid_since');
  end if;
  -- review 1: "the business is read-only" only while billing's closure still stands
  if v_kind = 'renewal_final' and app.billing_unpaid_read_only_since(v_req.organization_id) is null then
    return jsonb_build_object('refused', 'not_read_only');
  end if;
  select * into v_org from public.organizations o where o.id = v_job.organization_id;
  if v_org.id is null or v_org.deleted_at is not null or app.org_deletion_pending(v_org.id) then
    return jsonb_build_object('refused', 'business_closed');
  end if;
  if not exists (select 1 from public.memberships m
                  where m.organization_id = v_org.id and m.user_id = v_user and m.role = 'owner' and m.status = 'active') then
    return jsonb_build_object('refused', 'not_owner');
  end if;
  select u.email into v_email from auth.users u where u.id = v_user;
  if not app.email_address_ok(v_email) then
    return jsonb_build_object('refused', 'no_address');
  end if;
  update app.billing_notice_sends x set composed_at = now() where x.job_id = v_job.id;
  select app.signup_first_name(p.full_name) into v_first from public.profiles p where p.id = v_user;
  return jsonb_build_object(
    'to', v_email,
    'first_name', v_first,
    'business_name', app.signup_business_name(v_org.name),
    'kind', v_kind,
    'amount_agorot', coalesce(v_req.total_agorot, 0),
    'day', to_char(app.billing_day_of(v_org.id, app.billing_notice_ended_at(v_req.closed_at, v_req.finished_at, v_req.created_at)),
                   'YYYY-MM-DD'));
end;
$$;
revoke all on function public.billing_notice_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.billing_notice_compose(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
