-- =============================================================================
-- API-04: outgoing webhooks
-- =============================================================================
-- Owner, 2 December 2026, answer (636) א (docs/DECISIONS.md): outgoing webhooks in wave 4. The delivery to the customer's
-- address is a NEW OPS-04 job kind, `webhook.deliver`; https only, public addresses only (never private networks), no
-- redirects followed, an HMAC signature on every event with a secret per webhook, up to 5 retries with growing waits,
-- switched off after 24 hours of failures with a notice to the owners, a delivery log for owners and admins. Plan key:
-- `api_access` (Pro and up; owner (638) ב, (641) ב: "API ו-webhooks יוצאים").
--
-- What is stored:
-- * public.webhooks: one destination of a business (name, https address, the events it subscribes to from a closed list,
--   on/off). Owners and admins read it; nobody writes it directly but through the definers below; owners and admins delete
--   it (the delete policy; its deliveries and secret go with it by cascade). At most 20 a business. Audited.
-- * app.webhook_secrets: the signing secret's ciphertext only (INT-02's envelope, AES-256-GCM under PROVIDER_SECRETS_KEY,
--   made by the app; additional data = business and webhook). The database never sees the plain secret; it checks the
--   envelope's shape only. The plain secret is shown to the person once, right after it is made or replaced.
-- * public.webhook_deliveries: one line per event and destination: event type, record type and id, when it happened,
--   status (queued | delivered | failed | cancelled), tries, the last HTTP status code and a short error code, times.
--   NEVER the body sent or the body answered. Owners and admins read; server-written only. Kept 30 days by the pasted
--   purge file (_webhook_deliveries_purge.sql) through app.run_webhook_deliveries_purge (pg_cron, a no-op without it).
--
-- Events ("thin": ids and codes only; the customer reads the record through the API with its own key and rights):
-- lead|contact|deal .created|.updated|.deleted (to the recycle bin) and deal.won, taken from the existing outbox
-- (public.outbox_events, app.emit_event) by one AFTER INSERT trigger, app.webhook_fanout. Changes made by an import are not
-- sent (an import of 50,000 rows would queue 50,000 deliveries; the lead's choice); changes made by an automation or
-- through the API are. The body the worker sends: {id (the delivery), type, created_at, organization_id,
-- data {object, id}}; webhook.test (the settings page's "שליחת בדיקה") carries no record.
--
-- The worker (src/features/jobs/run-server.ts, same route and secret) claims webhook.deliver in its own pass and calls
-- with the service key only public.webhook_delivery_claim() and public.webhook_delivery_record() (service_role, definer,
-- the live lease only, pinned by md5 in test 456). The claim answers the address, the secret's ciphertext and the event's
-- ids; the app decrypts, resolves the host itself, refuses any address that is not public (judged on every resolved
-- address, IPv4 and IPv6 incl. mapped, at send time), connects to the vetted address (no second lookup), sends with a 10
-- second limit, never follows a redirect (3xx = failure) and reads at most 64 KB of the answer. The record call ends the
-- job itself: delivered; or a retry queued uncounted after 5 minutes, 30 minutes, 2, 6 and 15 hours (6 tries in all,
-- about 24 hours); or failed. Any failure starts the destination's failing clock (failing_since; cleared by a success);
-- a failure 24 hours or more after it switches the destination off (disabled_reason 'failing') and tells the active owners
-- and admins once (a `system` notice naming the destination only). Waiting deliveries of a switched-off destination, a
-- business that cannot write or without `api_access` end as cancelled when their turn comes. A person switches it on
-- again (the clock starts afresh).
-- Every statement is safe to run twice; no statement deletes and no line starts with drop.

-- ----------------------------------------------------------------------------
-- The job kind (owner (636) א)
-- ----------------------------------------------------------------------------
create or replace function app.job_kinds() returns text[]
language sql immutable
set search_path = ''
as $$ select array['message.send', 'import.run', 'export.run', 'digest.send', 'report.send', 'invite.send', 'invoice.issue',
                   'payment_link.create', 'payment_link.refund', 'signup.send', 'billing.charge',
                   'documents.pull', 'documents.import', 'waitlist.send', 'billing.notice',
                   'computed.refresh', 'computed.number', 'webhook.deliver']::text[] $$;
revoke all on function app.job_kinds() from public, anon, authenticated;

insert into app.job_kind_seen (kind) select k from unnest(app.job_kinds()) k on conflict (kind) do nothing;

-- 021410's body, plus webhook.deliver ({delivery_id}) (API-04, owner (636) א)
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
    else false
  end
$function$;
revoke all on function app.job_payload_ok(text, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The closed lists and the address rule
-- ----------------------------------------------------------------------------
-- = WEBHOOK_EVENTS in src/features/webhooks/model.ts (a unit test reads this migration)
create or replace function app.webhook_event_types() returns text[]
language sql immutable
set search_path = ''
as $$ select array['lead.created', 'lead.updated', 'lead.deleted',
                   'contact.created', 'contact.updated', 'contact.deleted',
                   'deal.created', 'deal.updated', 'deal.deleted', 'deal.won']::text[] $$;
revoke all on function app.webhook_event_types() from public, anon, authenticated;

-- The address a webhook may send to: BIZ-03's link rule (https, printable ASCII, no user name or password, a DNS host with
-- a letter top-level label, so never an IP literal; port 1..65535; at most 2,000 characters), and never a host under a
-- name that only resolves inside a network. = webhookUrlOk() in src/features/webhooks/url.ts; both read
-- tests/unit/fixtures/webhook-urls.json. The address it resolves to is judged again by the app at every send.
create or replace function app.webhook_url_ok(p_url text) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(
    app.qr_target_url_ok(p_url)
    and lower(regexp_replace(substring(p_url from '^https://([^/?#]+)'), ':[0-9]+$', ''))
        !~ '(^|\.)(localhost|local|internal|intranet|lan|home|corp|private|arpa|test|invalid|example|onion|localdomain)$',
    false)
$$;
revoke all on function app.webhook_url_ok(text) from public, anon, authenticated;

-- events: one or more of the closed list, each once
create or replace function app.webhook_events_ok(p_events text[]) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_events is not null
     and cardinality(p_events) between 1 and cardinality(app.webhook_event_types())
     and p_events <@ app.webhook_event_types()
     and array_position(p_events, null) is null
     and cardinality(p_events) = (select count(distinct e) from unnest(p_events) e)
$$;
revoke all on function app.webhook_events_ok(text[]) from public, anon, authenticated;

-- a name: 1..60 characters, no control or invisible characters
create or replace function app.webhook_name_ok(p_name text) returns boolean
language sql stable
set search_path = ''
as $$
  select p_name is not null and char_length(p_name) between 1 and 60 and p_name = btrim(p_name)
     and p_name !~ '[[:cntrl:]]' and p_name !~ app.document_invisible_class() and position(chr(65279) in p_name) = 0
$$;
revoke all on function app.webhook_name_ok(text) from public, anon, authenticated;

-- The wait before try n + 1 after try n failed (n = 1..5); null after the sixth. = WEBHOOK_RETRY_MINUTES in model.ts
create or replace function app.webhook_retry_delay(p_attempt integer) returns interval
language sql immutable
set search_path = ''
as $$
  select case p_attempt
    when 1 then interval '5 minutes'
    when 2 then interval '30 minutes'
    when 3 then interval '2 hours'
    when 4 then interval '6 hours'
    when 5 then interval '15 hours'
  end
$$;
revoke all on function app.webhook_retry_delay(integer) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The destinations
-- ----------------------------------------------------------------------------
create table if not exists public.webhooks (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  name             text not null,
  url              text not null,
  events           text[] not null,
  is_active        boolean not null default true,
  -- when and why it is off: 'manual' (a person) or 'failing' (24 hours of failures)
  disabled_at      timestamptz,
  disabled_reason  text,
  -- the first failure since the last success (server only)
  failing_since    timestamptz,
  last_success_at  timestamptz,
  last_failure_at  timestamptz,
  -- the first characters of the plain secret, to tell secrets apart on the screen (never enough to sign)
  secret_hint      text not null,
  secret_set_at    timestamptz not null default now(),
  created_by       uuid default auth.uid(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint webhooks_name_shape check (char_length(name) between 1 and 60 and name = btrim(name)),
  constraint webhooks_url_ok check (app.webhook_url_ok(url)),
  -- the closed list of app.webhook_event_types(), written out; each once is judged by the definers
  constraint webhooks_events_known check (
    cardinality(events) between 1 and 10
    and events <@ array['lead.created', 'lead.updated', 'lead.deleted', 'contact.created', 'contact.updated',
                        'contact.deleted', 'deal.created', 'deal.updated', 'deal.deleted', 'deal.won']::text[]
    and array_position(events, null) is null),
  constraint webhooks_state_shape check (
    (is_active and disabled_at is null and disabled_reason is null)
    or (not is_active and disabled_at is not null and disabled_reason in ('manual', 'failing'))),
  constraint webhooks_secret_hint_shape check (secret_hint ~ '^whsec_[A-Za-z0-9_-]{4}$')
);
create index if not exists webhooks_live_idx on public.webhooks (organization_id) where is_active;

comment on table public.webhooks is
  'API-04: an outgoing webhook of a business (https address, events from a closed list); the secret''s ciphertext is in app.webhook_secrets; plan key api_access';

alter table public.webhooks enable row level security;
revoke all on public.webhooks from anon, authenticated;
grant select, delete on public.webhooks to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'webhooks' and policyname = 'webhooks_select') then
    create policy webhooks_select on public.webhooks for select to authenticated
      using (app.is_admin(organization_id));
  end if;
  -- removing a destination is the safe side: allowed in a read-only business and without the plan key
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'webhooks' and policyname = 'webhooks_delete') then
    create policy webhooks_delete on public.webhooks for delete to authenticated
      using (app.is_admin(organization_id));
  end if;
end;
$$;

create or replace trigger webhooks_touch before update on public.webhooks
  for each row execute function app.touch_row();
create or replace trigger webhooks_audit after insert or delete or update of name, url, events, is_active, secret_set_at
  on public.webhooks
  for each row execute function app.audit_row();

-- The ciphertext of the signing secret, one per webhook. Schema app: no grants, RLS on with no policies (RVW-15).
create table if not exists app.webhook_secrets (
  webhook_id      uuid primary key,
  organization_id uuid not null,
  ciphertext      text not null check (app.secret_envelope_version(ciphertext) is not null),
  updated_at      timestamptz not null default now(),
  constraint webhook_secrets_webhook_fk foreign key (organization_id, webhook_id)
    references public.webhooks (organization_id, id) on delete cascade
);
create index if not exists webhook_secrets_org_idx on app.webhook_secrets (organization_id, webhook_id);
alter table app.webhook_secrets enable row level security;
revoke all on app.webhook_secrets from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The delivery log (ids and codes only; server-written)
-- ----------------------------------------------------------------------------
create table if not exists public.webhook_deliveries (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete cascade,
  webhook_id        uuid not null,
  event_type        text not null,
  record_type       text,
  record_id         uuid,
  occurred_at       timestamptz not null default now(),
  status            text not null default 'queued',
  attempts          integer not null default 0,
  last_attempt_at   timestamptz,
  next_attempt_at   timestamptz,
  last_status_code  integer,
  last_error_code   text,
  finished_at       timestamptz,
  created_at        timestamptz not null default now(),
  unique (organization_id, id),
  constraint webhook_deliveries_webhook_fk foreign key (organization_id, webhook_id)
    references public.webhooks (organization_id, id) on delete cascade,
  constraint webhook_deliveries_event_known check (
    event_type in ('lead.created', 'lead.updated', 'lead.deleted', 'contact.created', 'contact.updated', 'contact.deleted',
                   'deal.created', 'deal.updated', 'deal.deleted', 'deal.won', 'webhook.test')),
  constraint webhook_deliveries_record_shape check (
    (event_type = 'webhook.test' and record_type is null and record_id is null)
    or (event_type <> 'webhook.test' and record_type = split_part(event_type, '.', 1) and record_id is not null)),
  constraint webhook_deliveries_status_known check (status in ('queued', 'delivered', 'failed', 'cancelled')),
  constraint webhook_deliveries_attempts_range check (attempts between 0 and 50),
  constraint webhook_deliveries_status_code_range check (last_status_code is null or last_status_code between 100 and 599),
  constraint webhook_deliveries_error_code_shape check (last_error_code is null or last_error_code ~ '^[a-z0-9_]{1,40}$')
);
create index if not exists webhook_deliveries_webhook_idx
  on public.webhook_deliveries (organization_id, webhook_id, created_at desc);
create index if not exists webhook_deliveries_created_idx on public.webhook_deliveries (created_at);

comment on table public.webhook_deliveries is
  'API-04: one delivery of an outgoing webhook: event, record ids, status, tries and codes only, never a body; server-written';

alter table public.webhook_deliveries enable row level security;
revoke all on public.webhook_deliveries from anon, authenticated;
grant select on public.webhook_deliveries to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'webhook_deliveries'
                    and policyname = 'webhook_deliveries_select') then
    create policy webhook_deliveries_select on public.webhook_deliveries for select to authenticated
      using (app.is_admin(organization_id));
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Queueing one delivery (definer, no grants): the line and its job, in the writer's transaction
-- ----------------------------------------------------------------------------
create or replace function app.webhook_enqueue(p_org uuid, p_webhook uuid, p_event text, p_record_type text, p_record uuid,
                                               p_at timestamptz)
returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.webhook_deliveries (organization_id, webhook_id, event_type, record_type, record_id, occurred_at)
  values (p_org, p_webhook, p_event, p_record_type, p_record, coalesce(p_at, now()))
  returning id into v_id;
  perform app.enqueue_job(p_org, 'webhook.deliver', jsonb_build_object('delivery_id', v_id));
  return v_id;
end;
$$;
revoke all on function app.webhook_enqueue(uuid, uuid, text, text, uuid, timestamptz) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The events: one AFTER INSERT trigger on the outbox. Cheap when the business has no live destination (one index probe).
-- Never fails the writer: an error while queueing is caught with one warning (the delivery is lost, the record is kept).
-- ----------------------------------------------------------------------------
create or replace function app.webhook_fanout() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_kind text;
  v_events text[];
  v_status text;
  v_hook record;
begin
  if not exists (select 1 from public.webhooks w where w.organization_id = new.organization_id and w.is_active) then
    return null;
  end if;
  if new.entity_type not in ('lead', 'contact', 'deal') or coalesce(new.payload ->> 'origin', '') = 'import' then
    return null;
  end if;
  v_kind := split_part(new.event_type, '.', 2);
  if v_kind not in ('created', 'updated', 'deleted') then
    return null;
  end if;
  v_events := array[new.event_type];
  -- deal.won: a deal whose status moved into won (the rule of the deal_won automation trigger)
  if new.event_type = 'deal.updated' and coalesce(new.payload -> 'changed', '[]'::jsonb) ? 'status' then
    select d.status into v_status from public.deals d where d.organization_id = new.organization_id and d.id = new.entity_id;
    if v_status = 'won' then
      v_events := v_events || 'deal.won'::text;
    end if;
  end if;
  if not coalesce(app.org_has_feature(new.organization_id, 'api_access'), false) or not app.org_writable(new.organization_id) then
    return null;
  end if;
  -- the exception block (a subtransaction) only once a live destination may take the event
  begin
    for v_hook in
      select w.id, e.ev
        from public.webhooks w
        cross join lateral unnest(v_events) e(ev)
       where w.organization_id = new.organization_id and w.is_active and e.ev = any (w.events)
       order by w.id, e.ev
    loop
      perform app.webhook_enqueue(new.organization_id, v_hook.id, v_hook.ev, new.entity_type, new.entity_id, new.created_at);
    end loop;
  exception when others then
    raise warning 'webhook events not queued (%): %', new.id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.webhook_fanout() from public, anon, authenticated, service_role;

create or replace trigger outbox_events_webhooks after insert on public.outbox_events
  for each row execute function app.webhook_fanout();

-- ----------------------------------------------------------------------------
-- The owners' notice when a destination is switched off after 24 hours of failures (never fails the caller)
-- ----------------------------------------------------------------------------
create or replace function app.webhook_disabled_notice(p_org uuid, p_webhook uuid, p_name text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select p_org, m.user_id, 'system', 'webhook כובה אחרי 24 שעות של כישלונות',
         'היעד "' || p_name || '" לא קיבל אירועים במשך 24 שעות ולכן כובה. אפשר לבדוק ולהפעיל אותו מחדש בהגדרות > Webhooks.',
         'webhook', p_webhook
    from public.memberships m
   where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin');
exception when others then
  raise warning 'webhook notice not sent (%): %', p_webhook, sqlstate;
end;
$$;
revoke all on function app.webhook_disabled_notice(uuid, uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Staff: make, change, switch, replace the secret, test. Owners and admins; the plan key to make, change, switch on and
-- test; switching off is always allowed. Removal is the delete policy.
-- ----------------------------------------------------------------------------
create or replace function app.webhook_staff_check(p_org uuid, p_need_plan boolean) returns void
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_org is null or not app.is_admin(p_org) or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_need_plan and not coalesce(app.org_has_feature(p_org, 'api_access'), false) then
    raise exception 'webhooks are not in the plan' using errcode = 'P0001', hint = 'feature:api_access';
  end if;
end;
$$;
revoke all on function app.webhook_staff_check(uuid, boolean) from public, anon, authenticated, service_role;

-- the values a person sends, judged the same way on make and change
create or replace function app.webhook_values_check(p_name text, p_url text, p_events text[]) returns void
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not app.webhook_name_ok(btrim(coalesce(p_name, ''))) then
    raise exception 'the name is 1 to 60 characters' using errcode = 'P0001', hint = 'webhook:name';
  end if;
  if not app.webhook_url_ok(p_url) then
    raise exception 'the address must be a public https address' using errcode = 'P0001', hint = 'webhook:url';
  end if;
  if not app.webhook_events_ok(p_events) then
    raise exception 'pick one or more known events' using errcode = 'P0001', hint = 'webhook:events';
  end if;
end;
$$;
revoke all on function app.webhook_values_check(text, text, text[]) from public, anon, authenticated, service_role;

create or replace function app.webhook_secret_check(p_ciphertext text, p_hint text) returns void
language plpgsql immutable security definer
set search_path = ''
as $$
begin
  if app.secret_envelope_version(p_ciphertext) is null or p_hint is null or p_hint !~ '^whsec_[A-Za-z0-9_-]{4}$' then
    raise exception 'the secret is not an envelope' using errcode = 'P0001', hint = 'webhook:secret';
  end if;
end;
$$;
revoke all on function app.webhook_secret_check(text, text) from public, anon, authenticated, service_role;

-- The id is made by the app first: the secret's envelope is bound to it (additional data)
create or replace function public.webhook_create(p_org uuid, p_id uuid, p_name text, p_url text, p_events text[],
                                                 p_secret_ciphertext text, p_secret_hint text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_events text[];
begin
  perform app.webhook_staff_check(p_org, true);
  select array_agg(e order by array_position(app.webhook_event_types(), e)) into v_events
    from (select distinct e from unnest(coalesce(p_events, '{}'::text[])) e) d;
  perform app.webhook_values_check(p_name, p_url, v_events);
  perform app.webhook_secret_check(p_secret_ciphertext, p_secret_hint);
  if p_id is null then
    raise exception 'an id is needed' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('webhooks:' || p_org::text, 0));
  if (select count(*) from public.webhooks w where w.organization_id = p_org) >= 20 then
    raise exception 'too many webhooks' using errcode = 'P0001', hint = 'webhooks:max';
  end if;
  insert into public.webhooks (id, organization_id, name, url, events, secret_hint, created_by)
  values (p_id, p_org, btrim(p_name), p_url, v_events, p_secret_hint, auth.uid());
  insert into app.webhook_secrets (webhook_id, organization_id, ciphertext) values (p_id, p_org, p_secret_ciphertext);
  return jsonb_build_object('id', p_id);
end;
$$;
revoke all on function public.webhook_create(uuid, uuid, text, text, text[], text, text) from public, anon;
grant execute on function public.webhook_create(uuid, uuid, text, text, text[], text, text) to authenticated;

create or replace function public.webhook_update(p_org uuid, p_webhook uuid, p_name text, p_url text, p_events text[])
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_events text[];
begin
  perform app.webhook_staff_check(p_org, true);
  select array_agg(e order by array_position(app.webhook_event_types(), e)) into v_events
    from (select distinct e from unnest(coalesce(p_events, '{}'::text[])) e) d;
  perform app.webhook_values_check(p_name, p_url, v_events);
  update public.webhooks w set name = btrim(p_name), url = p_url, events = v_events
   where w.organization_id = p_org and w.id = p_webhook;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.webhook_update(uuid, uuid, text, text, text[]) from public, anon;
grant execute on function public.webhook_update(uuid, uuid, text, text, text[]) to authenticated;

-- On: needs the plan key; the failing clock starts afresh. Off: always allowed (the safe side); waiting deliveries end as
-- cancelled when their turn comes.
create or replace function public.webhook_set_active(p_org uuid, p_webhook uuid, p_active boolean) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if p_org is null or not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if coalesce(p_active, false) then
    perform app.webhook_staff_check(p_org, true);
    update public.webhooks w set is_active = true, disabled_at = null, disabled_reason = null, failing_since = null
     where w.organization_id = p_org and w.id = p_webhook and not w.is_active;
  else
    update public.webhooks w set is_active = false, disabled_at = now(), disabled_reason = 'manual'
     where w.organization_id = p_org and w.id = p_webhook and w.is_active;
  end if;
  if not exists (select 1 from public.webhooks w where w.organization_id = p_org and w.id = p_webhook) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.webhook_set_active(uuid, uuid, boolean) from public, anon;
grant execute on function public.webhook_set_active(uuid, uuid, boolean) to authenticated;

-- A new secret replaces the old one at once (the app shows the new one once)
create or replace function public.webhook_secret_set(p_org uuid, p_webhook uuid, p_secret_ciphertext text, p_secret_hint text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  perform app.webhook_staff_check(p_org, true);
  perform app.webhook_secret_check(p_secret_ciphertext, p_secret_hint);
  update public.webhooks w set secret_hint = p_secret_hint, secret_set_at = now()
   where w.organization_id = p_org and w.id = p_webhook;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  insert into app.webhook_secrets (webhook_id, organization_id, ciphertext, updated_at)
  values (p_webhook, p_org, p_secret_ciphertext, now())
  on conflict (webhook_id) do update set ciphertext = excluded.ciphertext, updated_at = excluded.updated_at;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.webhook_secret_set(uuid, uuid, text, text) from public, anon;
grant execute on function public.webhook_secret_set(uuid, uuid, text, text) to authenticated;

-- A test event (no record), also to a switched-off destination; tried once, never moves the failing clock. 5 per webhook
-- in 10 minutes (hint webhook:test_rate).
create or replace function public.webhook_test(p_org uuid, p_webhook uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform app.webhook_staff_check(p_org, true);
  perform 1 from public.webhooks w where w.organization_id = p_org and w.id = p_webhook for no key update;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if (select count(*) from public.webhook_deliveries d
       where d.organization_id = p_org and d.webhook_id = p_webhook and d.event_type = 'webhook.test'
         and d.created_at > now() - interval '10 minutes') >= 5 then
    raise exception 'too many tests' using errcode = 'P0001', hint = 'webhook:test_rate';
  end if;
  v_id := app.webhook_enqueue(p_org, p_webhook, 'webhook.test', null, null, now());
  return jsonb_build_object('delivery_id', v_id);
end;
$$;
revoke all on function public.webhook_test(uuid, uuid) from public, anon;
grant execute on function public.webhook_test(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The worker's two functions (service_role, the live lease only; pinned by md5 in test 456)
-- ----------------------------------------------------------------------------
-- ends a job the database decided about (no lease left behind)
create or replace function app.webhook_job_end(p_job uuid, p_note text) returns void
language sql volatile security definer
set search_path = ''
as $$
  update app.jobs j set status = 'done', lease_id = null, locked_until = null, finished_at = now(), last_error = p_note
   where j.id = p_job
$$;
revoke all on function app.webhook_job_end(uuid, text) from public, anon, authenticated, service_role;

-- {status: 'send', ...} for the app to send now; {status: 'cancelled'} when it is no longer due (the job is ended here);
-- {refused: 'stale'} for a lease that is not live
create or replace function public.webhook_delivery_claim(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_delivery public.webhook_deliveries;
  v_hook public.webhooks;
  v_secret text;
  v_reason text;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'webhook.deliver' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or not (v_job.locked_until > now()) then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('webhook.deliver', v_job.payload) then
    perform app.webhook_job_end(p_job, 'cancelled:invalid');
    return jsonb_build_object('status', 'cancelled');
  end if;
  select * into v_delivery from public.webhook_deliveries d
   where d.organization_id = v_job.organization_id and d.id = (v_job.payload ->> 'delivery_id')::uuid
   for update;
  if v_delivery.id is null or v_delivery.status <> 'queued' then
    perform app.webhook_job_end(p_job, 'cancelled:gone');
    return jsonb_build_object('status', 'cancelled');
  end if;
  select * into v_hook from public.webhooks w where w.organization_id = v_delivery.organization_id and w.id = v_delivery.webhook_id;
  select s.ciphertext into v_secret from app.webhook_secrets s
   where s.organization_id = v_delivery.organization_id and s.webhook_id = v_delivery.webhook_id;
  v_reason := case
    when v_hook.id is null then 'webhook_gone'
    when not v_hook.is_active and v_delivery.event_type <> 'webhook.test' then 'webhook_off'
    when not app.org_writable(v_delivery.organization_id) then 'business_closed'
    when not coalesce(app.org_has_feature(v_delivery.organization_id, 'api_access'), false) then 'plan'
    when v_secret is null then 'no_secret'
  end;
  if v_reason is not null then
    update public.webhook_deliveries d set status = 'cancelled', last_error_code = v_reason, finished_at = now(),
                                           next_attempt_at = null
     where d.id = v_delivery.id;
    perform app.webhook_job_end(p_job, 'cancelled:' || v_reason);
    return jsonb_build_object('status', 'cancelled');
  end if;
  update public.webhook_deliveries d set attempts = d.attempts + 1, last_attempt_at = now(), next_attempt_at = null
   where d.id = v_delivery.id;
  return jsonb_build_object(
    'status', 'send',
    'delivery_id', v_delivery.id,
    'webhook_id', v_hook.id,
    'organization_id', v_delivery.organization_id,
    'url', v_hook.url,
    'secret', v_secret,
    'event_type', v_delivery.event_type,
    'record_type', v_delivery.record_type,
    'record_id', v_delivery.record_id,
    'occurred_at', to_char(v_delivery.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'attempt', v_delivery.attempts + 1);
end;
$$;
revoke all on function public.webhook_delivery_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.webhook_delivery_claim(uuid, uuid) to service_role;

-- The outcome of one try: {status: delivered | retry | failed} (the job is ended or queued again here), or
-- {refused: 'stale'}. p_code: a short code of the app's (a-z0-9_), else 'error'; p_http: 100..599 or null.
create or replace function public.webhook_delivery_record(p_job uuid, p_lease uuid, p_ok boolean, p_http integer, p_code text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_delivery public.webhook_deliveries;
  v_hook public.webhooks;
  v_http integer := case when p_http between 100 and 599 then p_http end;
  v_code text := case when coalesce(p_ok, false) then null
                      when p_code ~ '^[a-z0-9_]{1,40}$' then p_code else 'error' end;
  v_test boolean;
  v_delay interval;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'webhook.deliver' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or not (v_job.locked_until > now())
     or not app.job_payload_ok('webhook.deliver', v_job.payload) then
    return jsonb_build_object('refused', 'stale');
  end if;
  select * into v_delivery from public.webhook_deliveries d
   where d.organization_id = v_job.organization_id and d.id = (v_job.payload ->> 'delivery_id')::uuid
   for update;
  if v_delivery.id is null or v_delivery.status <> 'queued' then
    perform app.webhook_job_end(p_job, 'cancelled:gone');
    return jsonb_build_object('status', 'failed');
  end if;
  v_test := v_delivery.event_type = 'webhook.test';
  select * into v_hook from public.webhooks w
   where w.organization_id = v_delivery.organization_id and w.id = v_delivery.webhook_id
   -- never blocks a writer whose new delivery line holds the webhook row FOR KEY SHARE
   for no key update;

  if coalesce(p_ok, false) then
    update public.webhook_deliveries d set status = 'delivered', last_status_code = v_http, last_error_code = null,
                                           finished_at = now(), next_attempt_at = null
     where d.id = v_delivery.id;
    if v_hook.id is not null and not v_test then
      -- written at most once a minute while it works (no churn of the row on a busy destination)
      update public.webhooks w set failing_since = null, last_success_at = now()
       where w.id = v_hook.id
         and (w.failing_since is not null or w.last_success_at is null or w.last_success_at < now() - interval '1 minute');
    end if;
    perform app.webhook_job_end(p_job, null);
    return jsonb_build_object('status', 'delivered');
  end if;

  if v_hook.id is not null and not v_test then
    update public.webhooks w set failing_since = coalesce(w.failing_since, now()), last_failure_at = now()
     where w.id = v_hook.id
     returning * into v_hook;
    -- 24 hours of failures: switched off, the owners and admins told once
    if v_hook.is_active and v_hook.failing_since <= now() - interval '24 hours' then
      update public.webhooks w set is_active = false, disabled_at = now(), disabled_reason = 'failing'
       where w.id = v_hook.id
       returning * into v_hook;
      perform app.webhook_disabled_notice(v_hook.organization_id, v_hook.id, v_hook.name);
    end if;
  end if;

  v_delay := case when not v_test and v_hook.id is not null and v_hook.is_active then app.webhook_retry_delay(v_delivery.attempts) end;
  if v_delay is not null then
    update public.webhook_deliveries d set last_status_code = v_http, last_error_code = v_code,
                                           next_attempt_at = now() + v_delay
     where d.id = v_delivery.id;
    -- queued again uncounted: the delivery counts its own tries (6), the queue's attempts count only crashes
    update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                          next_run_at = now() + v_delay, last_error = 'retry:' || coalesce(v_code, 'error')
     where j.id = p_job;
    return jsonb_build_object('status', 'retry');
  end if;
  update public.webhook_deliveries d set status = 'failed', last_status_code = v_http, last_error_code = v_code,
                                         finished_at = now(), next_attempt_at = null
   where d.id = v_delivery.id;
  perform app.webhook_job_end(p_job, 'failed:' || coalesce(v_code, 'error'));
  return jsonb_build_object('status', 'failed');
end;
$$;
revoke all on function public.webhook_delivery_record(uuid, uuid, boolean, integer, text) from public, anon, authenticated;
grant execute on function public.webhook_delivery_record(uuid, uuid, boolean, integer, text) to service_role;

-- ----------------------------------------------------------------------------
-- Retention: delivery lines older than 30 days are removed by the pasted _webhook_deliveries_purge.sql (it holds the
-- delete); this wrapper (pg_cron 'crm-webhook-deliveries-purge', daily 02:47 UTC) is a no-op while that file is missing.
-- ----------------------------------------------------------------------------
create or replace function app.run_webhook_deliveries_purge() returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.purge_webhook_deliveries(integer)') is null then
    return 0;
  end if;
  execute 'select app.purge_webhook_deliveries($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_webhook_deliveries_purge() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-webhook-deliveries-purge', '47 2 * * *', 'select app.run_webhook_deliveries_purge();');
  end if;
end;
$$;
