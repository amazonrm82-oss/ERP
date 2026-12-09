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
--   NEVER the body sent or the body answered. Owners and admins read; server-written only. Kept 90 days (owner (652) ב) by
--   the pasted purge file (_webhook_deliveries_purge.sql) through app.run_webhook_deliveries_purge (pg_cron, a no-op
--   without it).
-- * app.webhook_events: the events waiting to be fanned out (business, event, record type and id, time, source and the
--   API key's id when the change came through the API); no grants.
--
-- Events ("thin": ids and codes only; the customer reads the record through the API with its own key and rights):
-- lead|contact|company|deal|task .created|.updated|.deleted (to the recycle bin; owner (649) ג added companies and tasks,
-- which have a bin too) and deal.won, taken from the existing outbox
-- (public.outbox_events, app.emit_event) by one AFTER INSERT trigger, app.webhook_fanout. The writer only probes the live
-- destinations index and, when one subscribes, adds one compact row per event to app.webhook_events (review of 7 December
-- 2026: no subtransaction, no delivery and no job in the writer's transaction). An import's own writes are not sent (its
-- inserts, its update-mode updates under x-crm-import, a background import's writes under crm_background), nor the deletes
-- of undoing an import; changes made by an automation or through the API are. A deal made directly in a won stage also
-- sends deal.won. pg_cron 'crm-webhooks' (30 minutes of every hour, among those RVW-152's bound leaves free: at most 6
-- minutes apart; app.run_webhooks) fans the events out (app.webhook_drain): businesses in turn by id, starting after the
-- one the previous run served last (app.webhook_drain_turns, one row, no grants), skip locked, a 10 second budget, at most
-- 50 turns, one block a turn (a turn that fails is redone event by event, at most 60 blocks a run, and a failed event is
-- marked with its SQL state; events past that limit, a lock conflict, or a lock wait over 2 seconds, leave the business
-- for the next run); an `*.updated` event is coalesced into an untried delivery of the same destination and record
-- that no worker holds yet. pg_cron 'crm-webhook-sweep' (11 times an hour, at most 9 minutes apart, its own transaction,
-- app.run_webhook_sweep; minutes 5, 27 and 50 also start the fan-out, each in its own transaction) ends
-- deliveries whose job ended outside the record call (failed, job_ended). The body the worker sends: {id (the
-- delivery), type, created_at, organization_id, data {object, id, source, api_key_id?}}; webhook.test (the settings
-- page's "שליחת בדיקה") carries no record. Owner (650) א: changes made by an automation or through the API are sent, and
-- data.source tells which: 'automation' (a run of the engine: the outbox origin 'automation' and app.automation_run_id
-- naming a run of the business), 'api' (the public API's transaction-local claim crm_api_key names a key of the
-- business; data.api_key_id = that key's id, never the token), 'user' (a person's session) or, owner (657) ב, 'system'
-- (no person, automation or API: a public form, a booking, a server job); a receiver can ignore what its own key did
-- (the key's id is shown on the API keys page). Coalescing never merges events of different sources or keys.
-- Owner (654) ב: at most app.webhook_pending_max() (10,000) waiting deliveries a destination. The fan-out checks its
-- destinations at the end of each turn (one bounded index probe each); the oldest waiting deliveries beyond the cap that
-- no worker holds end as cancelled with code 'dropped' (their jobs refused), and the active owners and admins get one
-- `system` notice per destination and business day (app.webhook_backlog_notices).
-- Owner (655) ב: a destination's address uses port 443 (the default) or 8443 only; the sender refuses any other port too.
-- Owner (656) ב: every 4xx answer but 408 and 429 is final (401 and 403 too). Owner (658) א: dropped deliveries stay
-- 'cancelled' with code 'dropped'.
--
-- The worker (src/features/jobs/run-server.ts, same route and secret) claims webhook.deliver in its own pass (a batch sent
-- concurrently) and calls with the service key only public.webhook_delivery_claim() and public.webhook_delivery_record()
-- (service_role, definer, the live lease only, pinned by md5 in test 456). The claim answers the address, the secret's
-- ciphertext and the event's ids, or hands the job back while the destination has 4 tries in flight or a delivery waiting
-- its retry (order between deliveries is not guaranteed); the app decrypts, resolves the host itself, refuses any address that is not public (judged on every resolved
-- address, IPv4 and IPv6 incl. mapped, at send time), connects to the vetted address (no second lookup), sends with a 10
-- second limit, never follows a redirect (3xx = failure) and reads at most 64 KB of the answer. The record call ends the
-- job itself: delivered (done); or a retry handed back uncounted after 5 minutes, 30 minutes, 2, 6 and 16 hours (6 tries
-- in all, 24 hours 35 minutes, so even a single event's last failure is past the 24 hours); or failed (dead). A 4xx answer
-- other than 408 and 429 (401 and 403 included, owner (656) ב) is final at once (failed, no retry, never holding the
-- destination's other deliveries back); only a retryable failure (timeout, network, 5xx, 408, 429, a refused address)
-- waits for its retry and holds them. Any failure
-- starts the destination's failing clock (failing_since; cleared by a success); a failure 24 hours or more after it
-- switches the destination off (disabled_reason 'failing') and tells the active owners and admins once (a `system` notice
-- naming the destination only). Waiting deliveries of a switched-off destination, a business that cannot write or without
-- `api_access` end as cancelled (the job refused) when their turn comes. A person switches it on again (the clock starts
-- afresh). Delivery lines are kept 90 days by the pasted purge file (_webhook_deliveries_purge.sql, hourly in batches).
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
                   'company.created', 'company.updated', 'company.deleted',
                   'deal.created', 'deal.updated', 'deal.deleted', 'deal.won',
                   'task.created', 'task.updated', 'task.deleted']::text[] $$;
revoke all on function app.webhook_event_types() from public, anon, authenticated;

-- = WEBHOOK_SOURCES in src/features/webhooks/model.ts: who made the change an event carries (owner (650) א)
create or replace function app.webhook_sources() returns text[]
language sql immutable
set search_path = ''
as $$ select array['user', 'automation', 'api', 'system']::text[] $$;
revoke all on function app.webhook_sources() from public, anon, authenticated;

-- The address a webhook may send to: BIZ-03's link rule (https, printable ASCII, no user name or password, a DNS host with
-- a letter top-level label, so never an IP literal; at most 2,000 characters), never a host under a name that only
-- resolves inside a network, and (owner (655) ב) port 443, written or not, or 8443 only. = webhookUrlOk() in
-- src/features/webhooks/url.ts; both read tests/unit/fixtures/webhook-urls.json. The address it resolves to is judged
-- again by the app at every send.
create or replace function app.webhook_url_ok(p_url text) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(
    app.qr_target_url_ok(p_url)
    and lower(regexp_replace(substring(p_url from '^https://([^/?#]+)'), ':[0-9]+$', ''))
        !~ '(^|\.)(localhost|local|internal|intranet|lan|home|corp|private|arpa|test|invalid|example|onion|localdomain)$'
    and coalesce(substring(substring(p_url from '^https://([^/?#]+)') from ':([0-9]*)$'), '443') in ('443', '8443'),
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
    when 5 then interval '16 hours'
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
    cardinality(events) between 1 and 16
    and events <@ array['lead.created', 'lead.updated', 'lead.deleted', 'contact.created', 'contact.updated',
                        'contact.deleted', 'company.created', 'company.updated', 'company.deleted', 'deal.created',
                        'deal.updated', 'deal.deleted', 'deal.won', 'task.created', 'task.updated', 'task.deleted']::text[]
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
  -- real tries: counted when a try's outcome is recorded (or its job died), never when the same try is claimed again
  attempts          integer not null default 0,
  last_attempt_at   timestamptz,
  next_attempt_at   timestamptz,
  last_status_code  integer,
  last_error_code   text,
  finished_at       timestamptz,
  -- the OPS-04 job that carries it, and the lease of the try in flight (null when none is)
  job_id            uuid,
  sending_lease     uuid,
  -- owner (650) א, (657) ב: who made the change (user | automation | api | system) and, for api, the key's id (never the
  -- token; set null if the key's row is ever removed); none on a test
  source            text,
  api_key_id        uuid,
  created_at        timestamptz not null default now(),
  unique (organization_id, id),
  constraint webhook_deliveries_webhook_fk foreign key (organization_id, webhook_id)
    references public.webhooks (organization_id, id) on delete cascade,
  constraint webhook_deliveries_event_known check (
    event_type in ('lead.created', 'lead.updated', 'lead.deleted', 'contact.created', 'contact.updated', 'contact.deleted',
                   'company.created', 'company.updated', 'company.deleted', 'deal.created', 'deal.updated', 'deal.deleted',
                   'deal.won', 'task.created', 'task.updated', 'task.deleted', 'webhook.test')),
  constraint webhook_deliveries_record_shape check (
    (event_type = 'webhook.test' and record_type is null and record_id is null)
    or (event_type <> 'webhook.test' and record_type = split_part(event_type, '.', 1) and record_id is not null)),
  constraint webhook_deliveries_source_shape check (
    (event_type = 'webhook.test' and source is null and api_key_id is null)
    or (event_type <> 'webhook.test' and source in ('user', 'automation', 'api', 'system')
        and (api_key_id is null or source = 'api'))),
  -- the key of the business (its row goes only with its member, then the id is cleared)
  constraint webhook_deliveries_api_key_fk foreign key (organization_id, api_key_id)
    references public.api_keys (organization_id, id) on delete set null (api_key_id),
  constraint webhook_deliveries_status_known check (status in ('queued', 'delivered', 'failed', 'cancelled')),
  constraint webhook_deliveries_attempts_range check (attempts between 0 and 50),
  constraint webhook_deliveries_status_code_range check (last_status_code is null or last_status_code between 100 and 599),
  constraint webhook_deliveries_error_code_shape check (last_error_code is null or last_error_code ~ '^[a-z0-9_]{1,40}$'),
  constraint webhook_deliveries_sending_shape check (sending_lease is null or status = 'queued')
);
create index if not exists webhook_deliveries_webhook_idx
  on public.webhook_deliveries (organization_id, webhook_id, created_at desc);
create index if not exists webhook_deliveries_created_idx on public.webhook_deliveries (created_at);
-- the API key's foreign key (test 130)
create index if not exists webhook_deliveries_api_key_idx on public.webhook_deliveries (organization_id, api_key_id);
-- coalescing: an untried delivery of the same destination, record and event
create index if not exists webhook_deliveries_untried_idx
  on public.webhook_deliveries (organization_id, webhook_id, record_id, event_type) where status = 'queued' and attempts = 0;
-- a destination's try in flight, and its deliveries waiting a retry
create index if not exists webhook_deliveries_sending_idx on public.webhook_deliveries (webhook_id) where sending_lease is not null;
create index if not exists webhook_deliveries_retry_idx
  on public.webhook_deliveries (webhook_id, next_attempt_at) where status = 'queued' and attempts > 0;
-- the sweep: a waiting delivery by its job
create index if not exists webhook_deliveries_job_idx on public.webhook_deliveries (job_id) where status = 'queued';
-- owner (654) ב: a destination's waiting deliveries, newest first (the cap's bounded probe and the oldest beyond it)
create index if not exists webhook_deliveries_pending_idx
  on public.webhook_deliveries (webhook_id, created_at desc, id desc) where status = 'queued';

comment on table public.webhook_deliveries is
  'API-04: one delivery of an outgoing webhook: event, record ids, status, tries and codes only, never a body; server-written';

alter table public.webhook_deliveries enable row level security;
revoke all on public.webhook_deliveries from anon, authenticated;
-- every column but the worker's own (job_id, sending_lease)
grant select (id, organization_id, webhook_id, event_type, record_type, record_id, occurred_at, status, attempts,
              last_attempt_at, next_attempt_at, last_status_code, last_error_code, finished_at, source, api_key_id, created_at)
  on public.webhook_deliveries to authenticated;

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
-- The events waiting to be fanned out (review of 7 December 2026: the writer only adds one compact row per event; the
-- fan-out pass turns them into deliveries and jobs). Schema app: no grants, RLS on with no policies (RVW-15). A
-- fanned-out row keeps processed_at; the pasted purge file removes those a day later.
-- ----------------------------------------------------------------------------
create table if not exists app.webhook_events (
  id               bigint generated always as identity primary key,
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  event_type       text not null,
  record_type      text not null,
  record_id        uuid not null,
  occurred_at      timestamptz not null default now(),
  processed_at     timestamptz,
  -- the SQL state of an event the fan-out could not handle (marked processed, never lost silently)
  failed_code      text constraint webhook_events_failed_code_shape check (failed_code is null or failed_code ~ '^[0-9A-Z]{5}$'),
  -- owner (650) א: who made the change, judged in the writer's transaction; the API key's id for 'api' (never the token)
  source           text not null default 'user',
  api_key_id       uuid,
  constraint webhook_events_event_known check (
    event_type in ('lead.created', 'lead.updated', 'lead.deleted', 'contact.created', 'contact.updated', 'contact.deleted',
                   'company.created', 'company.updated', 'company.deleted', 'deal.created', 'deal.updated', 'deal.deleted',
                   'deal.won', 'task.created', 'task.updated', 'task.deleted')),
  constraint webhook_events_record_shape check (record_type = split_part(event_type, '.', 1)),
  constraint webhook_events_source_shape check (
    source in ('user', 'automation', 'api', 'system') and (api_key_id is null or source = 'api')),
  constraint webhook_events_api_key_fk foreign key (organization_id, api_key_id)
    references public.api_keys (organization_id, id) on delete set null (api_key_id)
);
create index if not exists webhook_events_api_key_idx on app.webhook_events (organization_id, api_key_id);
-- the foreign key's index (test 130)
create index if not exists webhook_events_org_fk_idx on app.webhook_events (organization_id);
-- the fan-out: the next business with waiting events (one index step a turn) and its oldest events
create index if not exists webhook_events_org_waiting_idx on app.webhook_events (organization_id, id) where processed_at is null;
create index if not exists webhook_events_processed_idx on app.webhook_events (processed_at) where processed_at is not null;
alter table app.webhook_events enable row level security;
revoke all on app.webhook_events from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Queueing one delivery (definer, no grants): the line and its job
-- ----------------------------------------------------------------------------
create or replace function app.webhook_enqueue(p_org uuid, p_webhook uuid, p_event text, p_record_type text, p_record uuid,
                                               p_at timestamptz, p_source text, p_api_key uuid)
returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id uuid := gen_random_uuid();
  v_job uuid;
begin
  v_job := app.enqueue_job(p_org, 'webhook.deliver', jsonb_build_object('delivery_id', v_id));
  insert into public.webhook_deliveries (id, organization_id, webhook_id, event_type, record_type, record_id, occurred_at, job_id,
                                         source, api_key_id)
  values (v_id, p_org, p_webhook, p_event, p_record_type, p_record, coalesce(p_at, now()), v_job, p_source, p_api_key);
  return v_id;
end;
$$;
revoke all on function app.webhook_enqueue(uuid, uuid, text, text, uuid, timestamptz, text, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The events: one AFTER INSERT trigger on the outbox, in the writer's transaction. It does as little as it can: one probe
-- of the live destinations index (nothing more for a business with no destination for the event), then one compact row
-- per event in app.webhook_events. No exception block (no subtransaction per row). Skipped: an import's own writes (its
-- inserts, origin 'import'; its update-mode updates, app.import_write_running and the x-crm-import header; a background
-- import's writes, the crm_background claim of a running import order of the business). Undoing an import is judged when
-- the event is fanned out (app.webhook_undo_delete).
-- ----------------------------------------------------------------------------
create or replace function app.webhook_fanout() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_events text[];
  v_status text;
  v_claims jsonb;
  v_claim text;
  v_source text;
  v_key uuid;
  v_run text;
begin
  -- exactly <record type>.<verb>, both from closed lists
  if new.entity_id is null or new.entity_type is null
     or new.entity_type not in ('lead', 'contact', 'company', 'deal', 'task')
     or new.event_type is null
     or new.event_type not in (new.entity_type || '.created', new.entity_type || '.updated', new.entity_type || '.deleted')
     or coalesce(new.payload ->> 'origin', '') = 'import' then
    return null;
  end if;
  v_events := array[new.event_type];
  -- deal.won: a deal made in a won stage, or moved into one
  if new.event_type = 'deal.created'
     or (new.event_type = 'deal.updated' and coalesce(new.payload -> 'changed', '[]'::jsonb) ? 'status') then
    v_events := v_events || 'deal.won'::text;
  end if;
  if not exists (select 1 from public.webhooks w
                  where w.organization_id = new.organization_id and w.is_active and w.events && v_events) then
    return null;
  end if;
  -- deal.won: a deal whose status moved into won (the rule of the deal_won automation trigger), read only now
  if cardinality(v_events) = 2 then
    select d.status into v_status from public.deals d where d.organization_id = new.organization_id and d.id = new.entity_id;
    if v_status is distinct from 'won' then
      v_events := array[new.event_type];
      if not exists (select 1 from public.webhooks w
                      where w.organization_id = new.organization_id and w.is_active and w.events && v_events) then
        return null;
      end if;
    end if;
  end if;
  if app.import_write_running(new.organization_id, new.entity_type) then
    return null;
  end if;
  v_claims := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_claim := v_claims ->> 'crm_background';
  if v_claim ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and exists (select 1 from public.background_requests r
                  where r.id = v_claim::uuid and r.organization_id = new.organization_id
                    and r.kind = 'import' and r.status = 'running') then
    return null;
  end if;
  -- owner (650) א, (657) ב: who made the change.
  -- automation: the outbox origin 'automation' AND a real run of the engine: app.automation_run_id names a run of this
  --   business (set only by app.execute_automation, the retry and the wait's resume, around the run's steps). Other server
  --   paths that set app.automation_running (a person's handover, transfer_records; conversion; sample data) are not one.
  -- api: the public API's transaction-local claim crm_api_key (set by public.api_* around the inner call) names a key of
  --   this business.
  -- user: a person's session (auth.uid()); system: anything else (a public form, a booking, a server job).
  v_run := current_setting('app.automation_run_id', true);
  v_claim := v_claims ->> 'crm_api_key';
  if coalesce(new.payload ->> 'origin', '') = 'automation'
     and v_run ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and exists (select 1 from public.automation_runs r where r.id = v_run::uuid and r.organization_id = new.organization_id) then
    v_source := 'automation';
  elsif v_claim ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and exists (select 1 from public.api_keys k where k.id = v_claim::uuid and k.organization_id = new.organization_id) then
    v_source := 'api';
    v_key := v_claim::uuid;
  elsif coalesce(new.actor_id, auth.uid()) is not null then
    v_source := 'user';
  else
    v_source := 'system';
  end if;
  insert into app.webhook_events (organization_id, event_type, record_type, record_id, occurred_at, source, api_key_id)
  select new.organization_id, e, new.entity_type, new.entity_id, new.created_at, v_source, v_key from unnest(v_events) e;
  return null;
end;
$$;
revoke all on function app.webhook_fanout() from public, anon, authenticated, service_role;

create or replace trigger outbox_events_webhooks after insert on public.outbox_events
  for each row execute function app.webhook_fanout();

-- Undoing an import moves its records to the bin in one transaction that also marks the job undone: the record's
-- deleted_at then equals the job's undone_at (both now()). Such a delete is not sent.
create or replace function app.webhook_undo_delete(p_org uuid, p_type text, p_record uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select case p_type
    when 'lead' then exists (select 1 from public.leads t join public.import_jobs j
                               on j.organization_id = t.organization_id and j.id = t.import_job_id
                              where t.organization_id = p_org and t.id = p_record
                                and j.status = 'undone' and t.deleted_at = j.undone_at)
    when 'contact' then exists (select 1 from public.contacts t join public.import_jobs j
                                  on j.organization_id = t.organization_id and j.id = t.import_job_id
                                 where t.organization_id = p_org and t.id = p_record
                                   and j.status = 'undone' and t.deleted_at = j.undone_at)
    when 'deal' then exists (select 1 from public.deals t join public.import_jobs j
                               on j.organization_id = t.organization_id and j.id = t.import_job_id
                              where t.organization_id = p_org and t.id = p_record
                                and j.status = 'undone' and t.deleted_at = j.undone_at)
    when 'company' then exists (select 1 from public.companies t join public.import_jobs j
                                  on j.organization_id = t.organization_id and j.id = t.import_job_id
                                 where t.organization_id = p_org and t.id = p_record
                                   and j.status = 'undone' and t.deleted_at = j.undone_at)
    when 'task' then exists (select 1 from public.tasks t join public.import_jobs j
                               on j.organization_id = t.organization_id and j.id = t.import_job_id
                              where t.organization_id = p_org and t.id = p_record
                                and j.status = 'undone' and t.deleted_at = j.undone_at)
    else false
  end
$$;
revoke all on function app.webhook_undo_delete(uuid, text, uuid) from public, anon, authenticated, service_role;

-- The fan-out (pg_cron 'crm-webhooks', through app.run_webhooks, app.webhook_drain below): businesses take turns by id,
-- starting after the business the previous run served last (app.webhook_drain_turns), at most p_per_business waiting events
-- a turn, oldest first, rows taken skip locked, within p_budget_ms and at most 50 blocks a run. Each event goes to the live
-- destinations that subscribe to it while the business can write and holds api_access; an `*.updated` event is coalesced
-- into an untried delivery of the same destination and record that no worker holds yet. A turn's events run in one block
-- and are marked processed together. A turn that meets a lock conflict leaves its events for the next run. A turn that fails
-- otherwise is redone event by event, each in its own block (the run's blocks stay under 60): an event that fails again is
-- marked processed with its SQL state in failed_code; events beyond the limit wait, unmarked, for the next run.
-- One waiting event to its subscribing live destinations (no grants): undo-import deletes skipped, `*.updated` coalesced
-- into an untried delivery no worker holds. Answers how many deliveries it queued. p_open = the business may send now.
create or replace function app.webhook_fanout_event(p_org uuid, p_event app.webhook_events, p_open boolean) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_hook record;
  v_k integer := 0;
begin
  if not p_open or (p_event.event_type like '%.deleted' and app.webhook_undo_delete(p_org, p_event.record_type, p_event.record_id)) then
    return 0;
  end if;
  for v_hook in select w.id from public.webhooks w
                 where w.organization_id = p_org and w.is_active and p_event.event_type = any (w.events)
                 order by w.id loop
    continue when p_event.event_type like '%.updated'
      and exists (select 1 from public.webhook_deliveries d join app.jobs j on j.id = d.job_id
                   where d.organization_id = p_org and d.webhook_id = v_hook.id and d.record_id = p_event.record_id
                     and d.event_type = p_event.event_type and d.status = 'queued' and d.attempts = 0
                     -- never across sources or API keys (owner (650) א: a receiver may ignore its own key's changes)
                     and d.source = p_event.source and d.api_key_id is not distinct from p_event.api_key_id
                     and d.sending_lease is null and j.status in ('queued', 'failed'));
    perform app.webhook_enqueue(p_org, v_hook.id, p_event.event_type, p_event.record_type, p_event.record_id, p_event.occurred_at,
                                p_event.source, p_event.api_key_id);
    v_k := v_k + 1;
  end loop;
  return v_k;
end;
$$;
revoke all on function app.webhook_fanout_event(uuid, app.webhook_events, boolean) from public, anon, authenticated, service_role;

-- The fan-out's place between runs: the business the last run served last (one row, server only; no foreign key, so a
-- deleted business only moves the next run on to the one after it).
create table if not exists app.webhook_drain_turns (
  id            boolean primary key default true check (id),
  last_business uuid not null,
  updated_at    timestamptz not null default now()
);
alter table app.webhook_drain_turns enable row level security;
revoke all on app.webhook_drain_turns from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Owner (654) ב: at most 10,000 waiting deliveries a destination. A transaction may lower the cap (setting
-- app.webhook_pending_max, used by the tests), never raise it.
-- ----------------------------------------------------------------------------
create or replace function app.webhook_pending_max() returns integer
language sql stable
set search_path = ''
as $$
  select case when coalesce(current_setting('app.webhook_pending_max', true), '') ~ '^[0-9]{1,5}$'
              then least(greatest(current_setting('app.webhook_pending_max', true)::integer, 1), 10000)
              else 10000 end
$$;
revoke all on function app.webhook_pending_max() from public, anon, authenticated, service_role;

-- the day (in the business's zone) a destination's owners were last told that old deliveries were dropped: one notice per
-- destination and business day. Schema app: no grants, RLS on with no policies (RVW-15); goes with the destination.
create table if not exists app.webhook_backlog_notices (
  webhook_id      uuid primary key,
  organization_id uuid not null,
  noticed_on      date not null,
  constraint webhook_backlog_notices_webhook_fk foreign key (organization_id, webhook_id)
    references public.webhooks (organization_id, id) on delete cascade
);
create index if not exists webhook_backlog_notices_org_idx on app.webhook_backlog_notices (organization_id, webhook_id);
alter table app.webhook_backlog_notices enable row level security;
revoke all on app.webhook_backlog_notices from public, anon, authenticated, service_role;

-- The cap, judged for every destination of a business after a fan-out turn queued deliveries (one bounded index probe a
-- destination: is there a waiting delivery past the cap's count, newest first?). The oldest waiting deliveries beyond the
-- cap end as cancelled with code 'dropped' and their jobs are refused; a delivery a worker holds (a try in flight, or a job
-- that is running or locked) is never touched: in the worker's lock order, the jobs first and then their deliveries, both
-- skip locked, so the cap may be passed for a moment and is judged again on the next turn. Answers how many it dropped. Never raises for a notice.
create or replace function app.webhook_backlog_trim(p_org uuid) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_max integer := app.webhook_pending_max();
  v_hook record;
  v_ids uuid[];
  v_jobs uuid[];
  v_k integer;
  v_n integer := 0;
  v_today date;
begin
  for v_hook in select w.id, w.name from public.webhooks w where w.organization_id = p_org order by w.id loop
    continue when not exists (select 1 from public.webhook_deliveries d
                               where d.webhook_id = v_hook.id and d.status = 'queued'
                               order by d.created_at desc, d.id desc offset v_max limit 1);
    -- the worker's lock order (job, then destination, then delivery): first the jobs of the waiting deliveries past the cap
    -- that no worker holds (queued or failed, taken skip locked, so a job being claimed keeps its delivery and its delivery
    -- row is never locked here), then only those jobs' deliveries, skip locked too
    select array_agg(j.id) into v_jobs
      from (select j.id from app.jobs j
             where j.id in (select x.job_id
                              from (select o.job_id, o.sending_lease from public.webhook_deliveries o
                                     where o.webhook_id = v_hook.id and o.status = 'queued'
                                     order by o.created_at desc, o.id desc offset v_max) x
                             where x.sending_lease is null and x.job_id is not null)
               and j.kind = 'webhook.deliver' and j.status in ('queued', 'failed')
             for update skip locked) j;
    continue when v_jobs is null;
    select array_agg(d.id) into v_ids
      from (select d.id from public.webhook_deliveries d
             where d.job_id = any (v_jobs) and d.webhook_id = v_hook.id and d.status = 'queued' and d.sending_lease is null
             for update skip locked) d;
    continue when v_ids is null;
    update public.webhook_deliveries d set status = 'cancelled', last_error_code = 'dropped', finished_at = now(),
                                           next_attempt_at = null
     where d.id = any (v_ids);
    get diagnostics v_k = row_count;
    update app.jobs j set status = 'refused', lease_id = null, locked_until = null, finished_at = now(),
                          last_error = 'cancelled:dropped'
     where j.id in (select d.job_id from public.webhook_deliveries d where d.id = any (v_ids));
    continue when v_k = 0;
    v_n := v_n + v_k;
    -- one notice per destination and business day, to the active owners and admins
    select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_today
      from public.organizations o where o.id = p_org;
    insert into app.webhook_backlog_notices as b (webhook_id, organization_id, noticed_on)
    values (v_hook.id, p_org, coalesce(v_today, current_date))
    on conflict (webhook_id) do update set noticed_on = excluded.noticed_on where b.noticed_on < excluded.noticed_on;
    if found then
      begin
        insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
        select p_org, m.user_id, 'system', 'משלוחי webhook ישנים בוטלו',
               'ליעד "' || v_hook.name || '" חיכו יותר מ-' || to_char(v_max, 'FM999,999')
               || ' משלוחים, ולכן הישנים ביותר בוטלו. כדאי לבדוק שהכתובת עונה, בהגדרות > Webhooks.',
               'webhook', v_hook.id
          from public.memberships m
         where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin');
      exception when others then
        raise warning 'webhook backlog notice not sent (%): %', v_hook.id, sqlstate;
      end;
    end if;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.webhook_backlog_trim(uuid) from public, anon, authenticated, service_role;

create or replace function app.webhook_drain(p_budget_ms integer default 10000, p_per_business integer default 500)
returns integer
language plpgsql volatile security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  v_deadline timestamptz := clock_timestamp() + make_interval(secs => least(greatest(coalesce(p_budget_ms, 10000), 100), 50000) / 1000.0);
  v_limit integer := least(greatest(coalesce(p_per_business, 500), 1), 5000);
  v_skip uuid[] := '{}';
  v_last uuid;
  v_served uuid;
  v_round_work boolean;
  v_turns integer := 0;
  v_redo integer;
  v_org uuid;
  v_open boolean;
  v_ids bigint[];
  v_ev app.webhook_events;
  v_k integer;
  v_n integer := 0;
begin
  -- start after the business the previous run served last, so a business high in the order is not starved by the cap below
  select t.last_business into v_last from app.webhook_drain_turns t where t.id;
  -- a run that starts part way may wrap once to the first business even if the part it saw held no work
  v_round_work := v_last is not null;
  loop
    -- v_turns counts the run's blocks (one a turn, plus a redone turn's blocks): a turn starts only below 50, so the run's
    -- subtransactions stay within one backend's subxid cache (64)
    exit when clock_timestamp() >= v_deadline or v_turns >= 50;
    -- the next business after the last one, by id: one step of the waiting index whatever the backlog
    select e.organization_id into v_org from app.webhook_events e
     where e.processed_at is null and (v_last is null or e.organization_id > v_last)
     order by e.organization_id limit 1;
    if v_org is null then
      -- a whole round done: start again from the first business, unless the round handled nothing
      exit when v_last is null or not v_round_work;
      v_last := null;
      v_round_work := false;
      continue;
    end if;
    v_last := v_org;
    -- a business whose turn met a lock conflict waits for the next run
    continue when v_org = any (v_skip);
    -- the turn's events, locked by the run itself (outside the turn's block, so a failed turn keeps them)
    select array_agg(x.id order by x.id) into v_ids
      from (select e.id from app.webhook_events e
             where e.organization_id = v_org and e.processed_at is null
             order by e.id limit v_limit
             for update skip locked) x;
    continue when v_ids is null;
    v_round_work := true;
    v_turns := v_turns + 1;
    v_served := v_org;
    -- one block a turn
    begin
      v_open := app.org_writable(v_org) and coalesce(app.org_has_feature(v_org, 'api_access'), false);
      v_k := 0;
      for v_ev in select e.* from app.webhook_events e where e.id = any (v_ids) order by e.id loop
        v_k := v_k + app.webhook_fanout_event(v_org, v_ev, v_open);
      end loop;
      -- owner (654) ב: the cap of waiting deliveries a destination, judged once the turn queued some (a redone turn's
      -- deliveries are judged on the business's next turn)
      if v_k > 0 then
        perform app.webhook_backlog_trim(v_org);
      end if;
      update app.webhook_events e set processed_at = now() where e.id = any (v_ids);
      v_n := v_n + v_k;
    exception
      when lock_not_available or deadlock_detected or serialization_failure then
        raise warning 'webhook events of % wait for the next run: %', v_org, sqlstate;
        v_skip := v_skip || v_org;
      when others then
        -- only a failed turn is redone event by event, each in its own block, at most 60 blocks a run counted with the
        -- turns (at least one event); a failed event is marked with its SQL state; past the limit the business waits for the
        -- next run, the events already redone stay marked and the rest stay waiting
        raise warning 'webhook events of % redone one by one: %', v_org, sqlstate;
        begin
          v_open := app.org_writable(v_org) and coalesce(app.org_has_feature(v_org, 'api_access'), false);
        exception when others then
          v_open := false;
        end;
        v_turns := v_turns + 1;
        v_redo := greatest(60 - v_turns, 1);
        for v_ev in select e.* from app.webhook_events e where e.id = any (v_ids) order by e.id loop
          if v_redo <= 0 then
            raise warning 'webhook events of % wait for the next run: redo limit', v_org;
            v_skip := v_skip || v_org;
            exit;
          end if;
          v_redo := v_redo - 1;
          v_turns := v_turns + 1;
          begin
            v_n := v_n + app.webhook_fanout_event(v_org, v_ev, v_open);
            update app.webhook_events e set processed_at = now() where e.id = v_ev.id;
          exception
            when lock_not_available or deadlock_detected or serialization_failure then
              raise warning 'webhook events of % wait for the next run: %', v_org, sqlstate;
              v_skip := v_skip || v_org;
              exit;
            when others then
              raise warning 'webhook event % not fanned out: %', v_ev.id, sqlstate;
              update app.webhook_events e set processed_at = now(), failed_code = sqlstate where e.id = v_ev.id;
          end;
        end loop;
    end;
  end loop;
  if v_served is not null then
    insert into app.webhook_drain_turns as t (id, last_business, updated_at) values (true, v_served, now())
    on conflict (id) do update set last_business = excluded.last_business, updated_at = excluded.updated_at;
  end if;
  return v_n;
end;
$$;
revoke all on function app.webhook_drain(integer, integer) from public, anon, authenticated, service_role;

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
-- and 20 per business in 10 minutes (hints webhook:test_rate, webhooks:test_rate), counted under the business's lock.
create index if not exists webhook_deliveries_tests_idx
  on public.webhook_deliveries (organization_id, created_at) where event_type = 'webhook.test';

create or replace function public.webhook_test(p_org uuid, p_webhook uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform app.webhook_staff_check(p_org, true);
  perform pg_advisory_xact_lock(hashtextextended('webhooks:' || p_org::text, 0));
  perform 1 from public.webhooks w where w.organization_id = p_org and w.id = p_webhook for no key update;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if (select count(*) from public.webhook_deliveries d
       where d.organization_id = p_org and d.webhook_id = p_webhook and d.event_type = 'webhook.test'
         and d.created_at > now() - interval '10 minutes') >= 5 then
    raise exception 'too many tests' using errcode = 'P0001', hint = 'webhook:test_rate';
  end if;
  if (select count(*) from public.webhook_deliveries d
       where d.organization_id = p_org and d.event_type = 'webhook.test'
         and d.created_at > now() - interval '10 minutes') >= 20 then
    raise exception 'too many tests in the business' using errcode = 'P0001', hint = 'webhooks:test_rate';
  end if;
  v_id := app.webhook_enqueue(p_org, p_webhook, 'webhook.test', null, null, now(), null, null);
  return jsonb_build_object('delivery_id', v_id);
end;
$$;
revoke all on function public.webhook_test(uuid, uuid) from public, anon;
grant execute on function public.webhook_test(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The worker's two functions (service_role, the live lease only; pinned by md5 in test 456) and their helpers
-- Lock order on every path: the job, then the destination (FOR NO KEY UPDATE, never blocking a writer's FK KEY SHARE),
-- then the delivery: the order of a person's delete of a destination and its cascade.
-- ----------------------------------------------------------------------------
-- ends a job the database decided about: done (delivered), dead (failed for good), refused (cancelled); no lease left
-- how many tries of one destination may be in flight at once (accepted limit: about 4 sends a destination at a time)
create or replace function app.webhook_in_flight_max() returns integer
language sql immutable
set search_path = ''
as $$ select 4 $$;
revoke all on function app.webhook_in_flight_max() from public, anon, authenticated, service_role;

create or replace function app.webhook_job_end(p_job uuid, p_status text, p_note text) returns void
language sql volatile security definer
set search_path = ''
as $$
  update app.jobs j set status = case when p_status in ('done', 'dead', 'refused') then p_status else 'dead' end,
                        lease_id = null, locked_until = null, finished_at = now(), last_error = p_note
   where j.id = p_job
$$;
revoke all on function app.webhook_job_end(uuid, text, text) from public, anon, authenticated, service_role;

-- hands a job back to the queue uncounted (a retry's wait, or a destination that is busy or waiting a retry)
create or replace function app.webhook_job_release(p_job uuid, p_at timestamptz, p_note text) returns void
language sql volatile security definer
set search_path = ''
as $$
  update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                        next_run_at = greatest(coalesce(p_at, now()), now()), last_error = p_note
   where j.id = p_job
$$;
revoke all on function app.webhook_job_release(uuid, timestamptz, text) from public, anon, authenticated, service_role;

-- A failed try of a record event: the destination's failing clock starts (or goes on); 24 hours or more after it the
-- destination is switched off and the active owners and admins are told once. Answers whether it is still on. The caller
-- holds the destination's row.
create or replace function app.webhook_failure_mark(p_org uuid, p_webhook uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_hook public.webhooks;
begin
  update public.webhooks w set failing_since = coalesce(w.failing_since, now()), last_failure_at = now()
   where w.organization_id = p_org and w.id = p_webhook
   returning * into v_hook;
  if v_hook.id is null then
    return false;
  end if;
  if v_hook.is_active and v_hook.failing_since <= now() - interval '24 hours' then
    update public.webhooks w set is_active = false, disabled_at = now(), disabled_reason = 'failing'
     where w.id = v_hook.id
     returning * into v_hook;
    perform app.webhook_disabled_notice(v_hook.organization_id, v_hook.id, v_hook.name);
  end if;
  return v_hook.is_active;
end;
$$;
revoke all on function app.webhook_failure_mark(uuid, uuid) from public, anon, authenticated, service_role;

-- {status: 'send', ...} for the app to send now; {status: 'cancelled'} when it is no longer due (the job is ended here as
-- refused); {status: 'busy'} when the destination has 4 tries in flight or a delivery waiting its retry (the job is handed
-- back uncounted, to run after it); {refused: 'stale'} for a lease that is not live
create or replace function public.webhook_delivery_claim(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_wid uuid;
  v_delivery public.webhook_deliveries;
  v_hook public.webhooks;
  v_secret text;
  v_reason text;
  v_wait timestamptz;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'webhook.deliver' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or not (v_job.locked_until > now()) then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('webhook.deliver', v_job.payload) then
    perform app.webhook_job_end(p_job, 'refused', 'cancelled:invalid');
    return jsonb_build_object('status', 'cancelled');
  end if;
  select d.webhook_id into v_wid from public.webhook_deliveries d
   where d.organization_id = v_job.organization_id and d.id = (v_job.payload ->> 'delivery_id')::uuid;
  if v_wid is null then
    perform app.webhook_job_end(p_job, 'refused', 'cancelled:gone');
    return jsonb_build_object('status', 'cancelled');
  end if;
  select * into v_hook from public.webhooks w where w.organization_id = v_job.organization_id and w.id = v_wid for no key update;
  select * into v_delivery from public.webhook_deliveries d
   where d.organization_id = v_job.organization_id and d.id = (v_job.payload ->> 'delivery_id')::uuid
   for update;
  if v_delivery.id is null or v_delivery.status <> 'queued' then
    perform app.webhook_job_end(p_job, 'refused', 'cancelled:gone');
    return jsonb_build_object('status', 'cancelled');
  end if;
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
                                           next_attempt_at = null, sending_lease = null
     where d.id = v_delivery.id;
    perform app.webhook_job_end(p_job, 'refused', 'cancelled:' || v_reason);
    return jsonb_build_object('status', 'cancelled');
  end if;
  if v_delivery.event_type <> 'webhook.test' then
    -- at most app.webhook_in_flight_max() tries in flight per destination (judged under the destination's row lock)
    if (select count(*) from public.webhook_deliveries d join app.jobs j on j.id = d.job_id
         where d.webhook_id = v_hook.id and d.id <> v_delivery.id and d.sending_lease is not null
           and j.status = 'running' and j.lease_id = d.sending_lease and j.locked_until > now()) >= app.webhook_in_flight_max() then
      perform app.webhook_job_release(p_job, now() + interval '20 seconds', 'wait:busy');
      return jsonb_build_object('status', 'busy');
    end if;
    -- a destination with a delivery waiting its retry (a timeout like any failure) takes nothing new before it
    select min(d.next_attempt_at) into v_wait from public.webhook_deliveries d
     where d.webhook_id = v_hook.id and d.id <> v_delivery.id and d.status = 'queued' and d.attempts > 0
       and d.next_attempt_at > now();
    if v_wait is not null then
      perform app.webhook_job_release(p_job, v_wait, 'wait:destination');
      return jsonb_build_object('status', 'busy');
    end if;
  end if;
  update public.webhook_deliveries d set sending_lease = p_lease, last_attempt_at = now(), next_attempt_at = null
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
    'source', v_delivery.source,
    'api_key_id', v_delivery.api_key_id,
    'occurred_at', to_char(v_delivery.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'attempt', v_delivery.attempts + 1);
end;
$$;
revoke all on function public.webhook_delivery_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.webhook_delivery_claim(uuid, uuid) to service_role;

-- The outcome of one try: {status: delivered | retry | failed} (the job is ended or handed back here), or
-- {refused: 'stale'}. p_code: a short code of the app's (a-z0-9_), else 'error'; p_http: 100..599 or null.
create or replace function public.webhook_delivery_record(p_job uuid, p_lease uuid, p_ok boolean, p_http integer, p_code text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_wid uuid;
  v_delivery public.webhook_deliveries;
  v_hook public.webhooks;
  v_http integer := case when p_http between 100 and 599 then p_http end;
  v_code text := case when coalesce(p_ok, false) then null
                      when p_code ~ '^[a-z0-9_]{1,40}$' then p_code else 'error' end;
  -- the destination refused this delivery for good: any 4xx answer but 408 (timeout) and 429 (too many requests);
  -- owner (656) ב: 401 and 403 are final too
  v_final boolean := not coalesce(p_ok, false)
                     and coalesce(p_http between 400 and 499 and p_http not in (408, 429), false);
  v_test boolean;
  v_active boolean;
  v_delay interval;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'webhook.deliver' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or not (v_job.locked_until > now())
     or not app.job_payload_ok('webhook.deliver', v_job.payload) then
    return jsonb_build_object('refused', 'stale');
  end if;
  select d.webhook_id into v_wid from public.webhook_deliveries d
   where d.organization_id = v_job.organization_id and d.id = (v_job.payload ->> 'delivery_id')::uuid;
  if v_wid is not null then
    select * into v_hook from public.webhooks w where w.organization_id = v_job.organization_id and w.id = v_wid for no key update;
    select * into v_delivery from public.webhook_deliveries d
     where d.organization_id = v_job.organization_id and d.id = (v_job.payload ->> 'delivery_id')::uuid
     for update;
  end if;
  if v_delivery.id is null or v_delivery.status <> 'queued' or v_delivery.sending_lease is distinct from p_lease then
    perform app.webhook_job_end(p_job, 'refused', 'cancelled:gone');
    return jsonb_build_object('status', 'failed');
  end if;
  v_test := v_delivery.event_type = 'webhook.test';

  if coalesce(p_ok, false) then
    update public.webhook_deliveries d set status = 'delivered', attempts = d.attempts + 1, last_status_code = v_http,
                                           last_error_code = null, finished_at = now(), next_attempt_at = null,
                                           sending_lease = null
     where d.id = v_delivery.id;
    if v_hook.id is not null and not v_test then
      -- written at most once a minute while it works (no churn of the row on a busy destination)
      update public.webhooks w set failing_since = null, last_success_at = now()
       where w.id = v_hook.id
         and (w.failing_since is not null or w.last_success_at is null or w.last_success_at < now() - interval '1 minute');
    end if;
    perform app.webhook_job_end(p_job, 'done', null);
    return jsonb_build_object('status', 'delivered');
  end if;

  if v_hook.id is not null and not v_test then
    v_active := app.webhook_failure_mark(v_hook.organization_id, v_hook.id);
  end if;
  -- only a retryable failure waits for its retry (and so holds the destination's other deliveries back)
  v_delay := case when not v_test and not v_final and coalesce(v_active, false) then app.webhook_retry_delay(v_delivery.attempts + 1) end;
  if v_delay is not null then
    update public.webhook_deliveries d set attempts = d.attempts + 1, last_status_code = v_http, last_error_code = v_code,
                                           next_attempt_at = now() + v_delay, sending_lease = null
     where d.id = v_delivery.id;
    -- handed back uncounted: the delivery counts its own tries (6), the queue's attempts count only crashes
    perform app.webhook_job_release(p_job, now() + v_delay, 'retry:' || coalesce(v_code, 'error'));
    return jsonb_build_object('status', 'retry');
  end if;
  update public.webhook_deliveries d set status = 'failed', attempts = d.attempts + 1, last_status_code = v_http,
                                         last_error_code = v_code, finished_at = now(), next_attempt_at = null,
                                         sending_lease = null
   where d.id = v_delivery.id;
  perform app.webhook_job_end(p_job, 'dead', 'failed:' || coalesce(v_code, 'error'));
  return jsonb_build_object('status', 'failed');
end;
$$;
revoke all on function public.webhook_delivery_record(uuid, uuid, boolean, integer, text) from public, anon, authenticated;
grant execute on function public.webhook_delivery_record(uuid, uuid, boolean, integer, text) to service_role;

-- A delivery whose job ended outside the record call (the handler threw until the queue gave up, a lease ran out on the
-- last try: dead; or refused without ending it) ends as failed with code job_ended, counted as a try, and moves the destination's
-- failing clock like any failure. Destination rows busy elsewhere are left for the next run.
-- the sweep's start: a webhook job that ended without ending its delivery. A done job always ended its delivery in the same
-- transaction (delivered); a refused one did too, except the record call's lease-mismatch path (its delivery may stay
-- queued), so refused stays; the other kinds are never read
create index if not exists jobs_webhook_unfinished_idx on app.jobs (finished_at)
  where kind = 'webhook.deliver' and status in ('dead', 'refused');

create or replace function app.webhook_sweep(p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_delivery public.webhook_deliveries;
  v_n integer := 0;
begin
  -- candidates, each through an index: a delivery a worker claimed (sending_lease set; at most 4 a destination), and a
  -- delivery whose webhook job died or was refused in the last day (jobs_webhook_unfinished_idx, then the delivery by its job)
  for v_row in
    select c.id, c.organization_id, c.webhook_id from (
      select d.id, d.organization_id, d.webhook_id, d.created_at from public.webhook_deliveries d
        left join app.jobs j on j.id = d.job_id
       where d.sending_lease is not null and d.status = 'queued'
         and (j.id is null or j.status in ('dead', 'refused'))
      union
      select d.id, d.organization_id, d.webhook_id, d.created_at from app.jobs j
        join public.webhook_deliveries d on d.job_id = j.id and d.status = 'queued'
       where j.kind = 'webhook.deliver' and j.status in ('dead', 'refused')
         and j.finished_at > now() - interval '1 day') c
     order by c.created_at
     limit least(greatest(coalesce(p_limit, 500), 1), 5000)
  loop
    begin
      perform 1 from public.webhooks w where w.organization_id = v_row.organization_id and w.id = v_row.webhook_id
         for no key update nowait;
      select * into v_delivery from public.webhook_deliveries d where d.id = v_row.id for update nowait;
      continue when v_delivery.id is null or v_delivery.status <> 'queued'
        or exists (select 1 from app.jobs j where j.id = v_delivery.job_id and j.status not in ('dead', 'refused'));
      update public.webhook_deliveries d set status = 'failed', attempts = least(d.attempts + 1, 50), last_error_code = 'job_ended',
                                             finished_at = now(), next_attempt_at = null, sending_lease = null
       where d.id = v_delivery.id;
      if v_delivery.event_type <> 'webhook.test' then
        perform app.webhook_failure_mark(v_delivery.organization_id, v_delivery.webhook_id);
      end if;
      v_n := v_n + 1;
    exception
      when lock_not_available or deadlock_detected then
        null;
      when others then
        raise warning 'webhook delivery % not swept: %', v_row.id, sqlstate;
    end;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.webhook_sweep(integer) from public, anon, authenticated, service_role;

-- The pass of pg_cron 'crm-webhooks' (30 minutes an hour): the fan-out within a 10 second budget (a destination row's
-- FK KEY SHARE taken by a new delivery lasts at most that long; accepted)
create or replace function app.run_webhooks() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  return app.webhook_drain(10000, 500);
end;
$$;
revoke all on function app.run_webhooks() from public, anon, authenticated, service_role;

-- pg_cron 'crm-webhook-sweep' (11 times an hour): the sweep in its own transaction, so its destination row locks never last
-- through the fan-out
create or replace function app.run_webhook_sweep() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  return app.webhook_sweep(500);
end;
$$;
revoke all on function app.run_webhook_sweep() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Retention: delivery lines older than 90 days (owner (652) ב) and fanned-out events older than a day are removed by the pasted
-- _webhook_deliveries_purge.sql (it holds the delete), in batches under a time budget; this wrapper (pg_cron
-- 'crm-webhook-deliveries-purge', hourly at :43) is a no-op while that file is missing.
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
    -- RVW-152: every minute already starts 14 jobs at some times of day, so the fan-out takes 30 of the minutes left free
    -- (at most 6 minutes apart) and the sweep, in its own transaction, 11 (at most 9 apart; 5, 27 and 50 shared with the
    -- fan-out; test 438)
    perform cron.schedule('crm-webhooks', '1,2,3,5,6,7,8,9,10,13,14,20,26,27,32,33,35,38,39,40,43,44,47,49,50,51,53,55,57,59 * * * *', 'select app.run_webhooks();');
    perform cron.schedule('crm-webhook-sweep', '5,11,16,21,27,31,36,41,46,50,56 * * * *', 'select app.run_webhook_sweep();');
    perform cron.schedule('crm-webhook-deliveries-purge', '43 * * * *', 'select app.run_webhook_deliveries_purge();');
  end if;
end;
$$;
