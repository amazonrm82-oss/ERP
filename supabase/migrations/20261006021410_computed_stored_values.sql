-- =============================================================================
-- FLD-12 follow-up: stored formula values, stored roll-ups for full viewers, and numbering of existing records
-- =============================================================================
-- Owner, 29 November 2026 (docs/DECISIONS.md, FLD-12):
-- * (540) ב: when the business OWNER creates a running number field, the records of that type that already exist are
--   numbered once, by created_at, each with an entry in the audit log. The bulk update runs in the background, in batches,
--   through the job queue (never in a migration), only for that business, can be followed on the screen, and can never run
--   twice for the same field. Owner, 30 November 2026, (547) ב: the same when an ADMIN creates it (app.membership_role
--   owner or admin; never a support session, a manager or member, or a server write without a session).
-- * (542) ב: formula values are stored and refreshed in the background (batches through the job queue, a cap per business),
--   so lists sort and filter by them.
-- * (543) ב: only formula values are stored for everyone. Roll-ups stay worked out per viewer when read, EXCEPT for a viewer
--   who sees every record of the type by the existing visibility rule (owner, admin, or the business's visibility
--   "everyone"): that viewer gets a stored roll-up, sortable and filterable. A partial viewer sees "לפי הרשומות שאתה רואה".
--
-- Two new OPS-04 job kinds (hard rule 5, answer (55)'s conditions: ids and codes only in the queue, the bodies pinned by md5
-- in test 424, their own "In use" line). Both run wholly in the database: the existing worker claims the job and calls ONE
-- service_role definer that does one bounded batch and answers {status: done | more | wait} or {refused: code}. No new
-- service-key file.
-- * computed.refresh {object_type}: public.computed_refresh_run(job, lease). One job per business and record type at a time
--   (public.computed_field_states.job_id). First the rows of records that have none (500 a batch), then up to 200 records
--   whose stored values are not current: worked out by public.computed_field_values (the very function the cards read; run
--   by the definer's owner, so a roll-up counts every linked row of the business), split into the formula part
--   (public.stored_formula_values) and the roll-up part (public.stored_rollup_values).
-- * computed.number {numbering_id}: public.computed_number_run(job, lease). 200 records a batch, in (created_at, id) order,
--   each updated through the ordinary path as the server (touch, audit entry, outbox event marked as an automation's so no
--   automation runs on it), with the transaction-local setting app.computed_number = '<field>:<record>' that
--   app.custom_fields_computed (redefined here: 021401's body plus the marked lines) honours only with no session
--   (auth.uid() is null) and only for a record that has no number yet. Two walks: the cursor walk, then one more walk from the
--   start for a record a concurrent write held or committed late. Gap-tolerant, like the running number itself. Review:
--   sample records (app.sample_records) are never counted or numbered; the write keeps updated_at and updated_by (trigger
--   *_zzzzz_computed_number_keep), so an import stays undoable; each record has its own savepoint (a failure is skipped
--   and counted in the second walk, `skipped`); a field switched off waits; a change only to running numbers marks no
--   formula stale.
-- * A per-business cap: 2,000 records a minute across both kinds (app.computed_work_minutes, one row per business); over it
--   the job waits for the next minute. On 'more' the job's next_run_at becomes now(), so claim_jobs' oldest-first turn
--   reaches other businesses' jobs before this one again.
-- * The sweep app.queue_computed_jobs() (pg_cron 'crm-computed-fields', every minute) queues a refresh where a business's
--   record type has work (a definition changed, a stale row, a new business day for a formula that reads today()) and no
--   live job, and re-queues a numbering whose job died (not before an hour has passed). At most 500 a run.
--
-- What makes a stored value stale (a stale value is never used: the computed fields below answer null for it, so the row
-- sorts as empty and matches no value filter; the cell itself always shows the live value of computed_field_values):
-- * a change of the record's own inputs (custom_fields; a deal's amount and expected close date): statement-level AFTER
--   UPDATE triggers on leads, contacts, companies and deals mark the record's formula row (stale_since);
-- * a change of a linked row a roll-up counts (tasks, deals, contacts, deal_contacts): statement-level triggers mark the
--   parents' roll-up rows; update only, never an insert (an organization's cascade never meets a foreign key);
-- * a change of a definition (a formula or roll-up field added, removed, switched, changed; a formula's input field removed,
--   switched, retyped or renamed) or of the business's time zone: public.computed_field_states.generation goes up by one, and
--   a row is current only while its generation equals the state's;
-- * a formula that reads today(): a row is current only on the business day it was worked out (computed_on). Accepted
--   (review 8): after the business's midnight such rows sort as empty until the day's refresh reaches them (minutes for a
--   few thousand records, the cap of 2,000 a minute for more).
-- A new record gets its two rows (stale) from a statement-level AFTER INSERT trigger while its type has a formula or roll-up
-- field; records that existed before the first such field get theirs from the refresh job.
--
-- Who reads what:
-- * public.stored_formula_values: whoever reads the record (select policy: the record, read under the reader's own RLS).
-- * public.stored_rollup_values: only a viewer for whom app.my_record_orgs() answers reads_all (the first branch of the
--   leads, contacts, companies, deals and tasks select policies: a support session, an owner or admin, or visibility
--   'org'); such a viewer reads every linked row, so the stored figure equals the live one and tells nothing new. A partial
--   viewer reads no row (test 424 proves it, with a deal of another rep).
-- * public.stored_formulas(<record>) / public.stored_rollups(<record>): FROM-less invoker SQL wrappers (inlined, no SET
--   clause, so the advisor's function_search_path_mutable on the eight is expected) over the definer readers
--   app.stored_formula_of / app.stored_rollup_of (review HIGH 1: one cheap call a row instead of a plan under the stored
--   tables' RLS). A reader re-reads the record's real owner and team by primary key and applies its read rule
--   (app.stored_record_readable: app.can_read_record, else the HEB-08 deputy rule; a roll-up: app.can_read_record with no
--   owner and team = reads_all), then answers the stored {key: value} only while current; lists order and filter by
--   stored_formulas->key / stored_rollups->key (test 424 holds a bound on 10,000 leads).
-- * public.computed_full_view(org): the same reads_all, for the screens (sorting by a roll-up; the partial line).
-- * public.computed_numbering_status(org): owners and admins, the numbering runs (definer; the advisor's finding is expected).
-- Every statement is safe to run twice; no statement deletes and no line starts with drop.

-- ----------------------------------------------------------------------------
-- The job kinds (owner (540) ב, (542) ב)
-- ----------------------------------------------------------------------------
create or replace function app.job_kinds() returns text[]
language sql immutable
set search_path = ''
as $$ select array['message.send', 'import.run', 'export.run', 'digest.send', 'report.send', 'invite.send', 'invoice.issue',
                   'payment_link.create', 'payment_link.refund', 'signup.send', 'billing.charge',
                   'documents.pull', 'documents.import', 'waitlist.send', 'billing.notice',
                   'computed.refresh', 'computed.number']::text[] $$;
revoke all on function app.job_kinds() from public, anon, authenticated;

insert into app.job_kind_seen (kind) select k from unnest(app.job_kinds()) k on conflict (kind) do nothing;

-- 021384's body, plus computed.refresh ({object_type}) and computed.number ({numbering_id}) (FLD-12, owner (540) ב, (542) ב)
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
    else false
  end
$function$;
revoke all on function app.job_payload_ok(text, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The state of a business's record type (one row each; members read)
-- ----------------------------------------------------------------------------
create table if not exists public.computed_field_states (
  id                   uuid primary key default gen_random_uuid(),
  organization_id      uuid not null references public.organizations (id) on delete cascade,
  object_type          text not null check (object_type in ('lead', 'contact', 'company', 'deal')),
  -- goes up by one on every change of a definition a stored value depends on; a stored row is current only at this number
  generation           integer not null default 1 check (generation >= 1),
  -- the generation for which every record of the type has its two rows
  rows_generation      integer not null default 0 check (rows_generation >= 0),
  -- the generation the refresh last finished
  refreshed_generation integer not null default 0 check (refreshed_generation >= 0),
  -- the business day the refresh last finished (a formula that reads today() is current only on that day)
  refreshed_on         date,
  has_formulas         boolean not null default false,
  has_rollups          boolean not null default false,
  uses_today           boolean not null default false,
  -- the refresh job of the type (at most one live)
  job_id               uuid,
  -- review 5: where the walk that gives records their rows stands (by id, an index range a batch)
  rows_cursor          uuid,
  -- delta review B: the walk runs twice (the second from the start, for a record committed while the first went by)
  rows_pass            smallint not null default 1 check (rows_pass in (1, 2)),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, object_type)
);
comment on table public.computed_field_states is
  'FLD-12 (owner (542) ב): per business and record type, the generation of the stored computed values and their refresh; written by the server only';

alter table public.computed_field_states enable row level security;
revoke all on public.computed_field_states from anon, authenticated;
grant select on public.computed_field_states to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'computed_field_states' and policyname = 'computed_field_states_select') then
    create policy computed_field_states_select on public.computed_field_states for select to authenticated
      using (app.is_member(organization_id));
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The stored values: a formula part for every reader of the record, a roll-up part for full viewers only
-- ----------------------------------------------------------------------------
create table if not exists public.stored_formula_values (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  object_type     text not null check (object_type in ('lead', 'contact', 'company', 'deal')),
  lead_id         uuid,
  contact_id      uuid,
  company_id      uuid,
  deal_id         uuid,
  record_id       uuid generated always as (coalesce(lead_id, contact_id, company_id, deal_id)) stored,
  -- {field key: number}: the active formula fields with a value (a missing key = empty)
  fields          jsonb not null default '{}'::jsonb check (jsonb_typeof(fields) = 'object'),
  -- the state's generation these values were worked out for (0 = never)
  generation      integer not null default 0 check (generation >= 0),
  -- the business day they were worked out on
  computed_on     date,
  -- an input changed after they were worked out
  stale_since     timestamptz,
  refreshed_at    timestamptz,
  created_at      timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, lead_id),
  unique (organization_id, contact_id),
  unique (organization_id, company_id),
  unique (organization_id, deal_id),
  unique (organization_id, object_type, record_id),
  constraint stored_formula_values_subject check (
    (object_type = 'lead') = (lead_id is not null) and (object_type = 'contact') = (contact_id is not null)
    and (object_type = 'company') = (company_id is not null) and (object_type = 'deal') = (deal_id is not null)),
  constraint stored_formula_values_lead_fkey foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete cascade,
  constraint stored_formula_values_contact_fkey foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade,
  constraint stored_formula_values_company_fkey foreign key (organization_id, company_id)
    references public.companies (organization_id, id) on delete cascade,
  constraint stored_formula_values_deal_fkey foreign key (organization_id, deal_id)
    references public.deals (organization_id, id) on delete cascade
);
create index if not exists stored_formula_values_stale_idx on public.stored_formula_values (organization_id, object_type)
  where stale_since is not null;
create index if not exists stored_formula_values_generation_idx on public.stored_formula_values (organization_id, object_type, generation);
comment on table public.stored_formula_values is
  'FLD-12 (owner (542) ב): the stored formula values of a record, refreshed by the computed.refresh job; whoever reads the record reads them';

create table if not exists public.stored_rollup_values (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  object_type     text not null check (object_type in ('lead', 'contact', 'company', 'deal')),
  lead_id         uuid,
  contact_id      uuid,
  company_id      uuid,
  deal_id         uuid,
  record_id       uuid generated always as (coalesce(lead_id, contact_id, company_id, deal_id)) stored,
  -- {field key: count or agorot} over EVERY linked row of the business
  fields          jsonb not null default '{}'::jsonb check (jsonb_typeof(fields) = 'object'),
  generation      integer not null default 0 check (generation >= 0),
  stale_since     timestamptz,
  refreshed_at    timestamptz,
  created_at      timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, lead_id),
  unique (organization_id, contact_id),
  unique (organization_id, company_id),
  unique (organization_id, deal_id),
  unique (organization_id, object_type, record_id),
  constraint stored_rollup_values_subject check (
    (object_type = 'lead') = (lead_id is not null) and (object_type = 'contact') = (contact_id is not null)
    and (object_type = 'company') = (company_id is not null) and (object_type = 'deal') = (deal_id is not null)),
  constraint stored_rollup_values_lead_fkey foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete cascade,
  constraint stored_rollup_values_contact_fkey foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade,
  constraint stored_rollup_values_company_fkey foreign key (organization_id, company_id)
    references public.companies (organization_id, id) on delete cascade,
  constraint stored_rollup_values_deal_fkey foreign key (organization_id, deal_id)
    references public.deals (organization_id, id) on delete cascade
);
create index if not exists stored_rollup_values_stale_idx on public.stored_rollup_values (organization_id, object_type)
  where stale_since is not null;
create index if not exists stored_rollup_values_generation_idx on public.stored_rollup_values (organization_id, object_type, generation);
comment on table public.stored_rollup_values is
  'FLD-12 (owner (543) ב): the business-wide roll-up values of a record; only a viewer who reads every record (reads_all) reads them';

alter table public.stored_formula_values enable row level security;
alter table public.stored_rollup_values enable row level security;
revoke all on public.stored_formula_values from anon, authenticated;
revoke all on public.stored_rollup_values from anon, authenticated;
grant select on public.stored_formula_values to authenticated;
grant select on public.stored_rollup_values to authenticated;

do $$
begin
  -- whoever reads the record (its own select policy, through the subquery), and nobody else
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'stored_formula_values' and policyname = 'stored_formula_values_select') then
    create policy stored_formula_values_select on public.stored_formula_values for select to authenticated
      using ((lead_id is not null and exists (select 1 from public.leads r
                                               where r.organization_id = stored_formula_values.organization_id and r.id = stored_formula_values.lead_id))
             or (contact_id is not null and exists (select 1 from public.contacts r
                                                     where r.organization_id = stored_formula_values.organization_id and r.id = stored_formula_values.contact_id))
             or (company_id is not null and exists (select 1 from public.companies r
                                                     where r.organization_id = stored_formula_values.organization_id and r.id = stored_formula_values.company_id))
             or (deal_id is not null and exists (select 1 from public.deals r
                                                  where r.organization_id = stored_formula_values.organization_id and r.id = stored_formula_values.deal_id)));
  end if;
  -- owner (543) ב: only a viewer who sees every record of the business (the first branch of the record policies)
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'stored_rollup_values' and policyname = 'stored_rollup_values_select') then
    create policy stored_rollup_values_select on public.stored_rollup_values for select to authenticated
      using (organization_id in (select r.organization_id from app.my_record_orgs() r where r.reads_all));
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Numbering runs (owner (540) ב; schema app, RLS on, no grants)
-- ----------------------------------------------------------------------------
create table if not exists app.computed_numberings (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete cascade,
  field_id          uuid not null,
  object_type       text not null check (object_type in ('lead', 'contact', 'company', 'deal')),
  -- the owner or admin who created the field
  requested_by      uuid not null,
  -- the records created up to this moment are numbered (the field's own creation)
  cutoff_at         timestamptz not null,
  -- the numbers kept for them: next_number .. reserved_last, given in (created_at, id) order
  next_number       bigint not null check (next_number >= 1),
  reserved_last     bigint not null check (reserved_last >= 1),
  total             integer not null check (total >= 1),
  done              integer not null default 0 check (done >= 0),
  -- review 4: records whose write raised (skipped, counted, never retried)
  skipped           integer not null default 0 check (skipped >= 0),
  -- 1 = the cursor walk, 2 = one more walk from the start (a record held or committed late)
  phase             smallint not null default 1 check (phase in (1, 2)),
  cursor_created_at timestamptz,
  cursor_id         uuid,
  status            text not null default 'queued' check (status in ('queued', 'running', 'done')),
  job_id            uuid,
  created_at        timestamptz not null default now(),
  started_at        timestamptz,
  finished_at       timestamptz,
  -- once ever per field (owner (540) ב: never twice for the same field)
  unique (organization_id, field_id),
  foreign key (organization_id, field_id) references public.field_definitions (organization_id, id) on delete cascade
);
alter table app.computed_numberings enable row level security;
revoke all on app.computed_numberings from public, anon, authenticated, service_role;

-- the cap per business (one row each; the minute's count)
create table if not exists app.computed_work_minutes (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  minute          timestamptz not null,
  records         integer not null default 0 check (records >= 0)
);
alter table app.computed_work_minutes enable row level security;
revoke all on app.computed_work_minutes from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Helpers
-- ----------------------------------------------------------------------------
-- the record's column and table of a record type
create or replace function app.computed_record_column(p_type text) returns text
language sql immutable
set search_path = ''
as $$ select case p_type when 'lead' then 'lead_id' when 'contact' then 'contact_id'
                         when 'company' then 'company_id' when 'deal' then 'deal_id' end $$;
revoke all on function app.computed_record_column(text) from public, anon, authenticated;

create or replace function app.computed_record_table(p_type text) returns text
language sql immutable
set search_path = ''
as $$ select case p_type when 'lead' then 'leads' when 'contact' then 'contacts'
                         when 'company' then 'companies' when 'deal' then 'deals' end $$;
revoke all on function app.computed_record_table(text) from public, anon, authenticated;

-- the business day as public.computed_field_values reads it
create or replace function app.computed_today(p_org uuid) returns date
language sql stable security definer
set search_path = ''
as $$ select (now() at time zone coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem'))::date $$;
revoke all on function app.computed_today(uuid) from public, anon, authenticated;

-- the records a minute per business, across both kinds
create or replace function app.computed_records_per_minute() returns integer
language sql immutable
set search_path = ''
as $$ select 2000 $$;
revoke all on function app.computed_records_per_minute() from public, anon, authenticated;

-- count p_records of work for the business in this minute (0 = only ask); false when the minute's cap was already
-- reached before this call
create or replace function app.computed_take_work(p_org uuid, p_records integer) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_minute timestamptz := date_trunc('minute', now());
  v_row app.computed_work_minutes;
begin
  insert into app.computed_work_minutes as w (organization_id, minute, records) values (p_org, v_minute, 0)
  on conflict (organization_id) do update set minute = excluded.minute, records = 0 where w.minute < excluded.minute;
  select * into v_row from app.computed_work_minutes w where w.organization_id = p_org for update;
  if v_row.records >= app.computed_records_per_minute() then
    return false;
  end if;
  update app.computed_work_minutes w set records = w.records + greatest(coalesce(p_records, 0), 0) where w.organization_id = p_org;
  return true;
end;
$$;
revoke all on function app.computed_take_work(uuid, integer) from public, anon, authenticated, service_role;

-- A definition changed: the state's generation goes up and its flags are judged again (definer; never for a business that is
-- going away, so the organization's own cascade never meets the foreign key)
create or replace function app.computed_state_bump(p_org uuid, p_type text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_formulas boolean;
  v_rollups boolean;
  v_today boolean;
begin
  if p_org is null or p_type not in ('lead', 'contact', 'company', 'deal') or not app.org_exists(p_org) then
    return;
  end if;
  select coalesce(bool_or(d.field_type = 'formula'), false), coalesce(bool_or(d.field_type = 'rollup'), false),
         -- a formula that reads today() (a field key never holds '(')
         coalesce(bool_or(d.field_type = 'formula' and lower(coalesce(d.computed ->> 'expression', '')) ~ 'today[[:space:]]*\('), false)
    into v_formulas, v_rollups, v_today
    from public.field_definitions d
   where d.organization_id = p_org and d.object_type = p_type and d.is_active and d.field_type in ('formula', 'rollup');
  insert into public.computed_field_states as s (organization_id, object_type, generation, has_formulas, has_rollups, uses_today)
  values (p_org, p_type, 1, v_formulas, v_rollups, v_today)
  on conflict (organization_id, object_type) do update
     set generation = s.generation + 1, has_formulas = excluded.has_formulas, has_rollups = excluded.has_rollups,
         uses_today = excluded.uses_today,
         -- delta review A: a type that had fields and every row keeps them complete (no walk again); a walk under way goes
         -- on where it stands; only a type that had no field starts the walk from the beginning
         rows_generation = case when (s.has_formulas or s.has_rollups) and s.rows_generation = s.generation
                                then s.generation + 1 else s.rows_generation end,
         rows_cursor = case when s.has_formulas or s.has_rollups then s.rows_cursor end,
         rows_pass = case when s.has_formulas or s.has_rollups then s.rows_pass else 1 end,
         updated_at = now();
end;
$$;
revoke all on function app.computed_state_bump(uuid, text) from public, anon, authenticated, service_role;

-- AFTER insert, update or delete of a field definition: bump only for what a stored value depends on
create or replace function app.field_definitions_computed_bump() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_org uuid := coalesce(new.organization_id, old.organization_id);
  v_bump boolean := false;
begin
  if tg_op = 'INSERT' then
    v_bump := new.field_type in ('formula', 'rollup')
              or (app.formula_input_kind(new.field_type) is not null
                  and exists (select 1 from public.computed_field_states s
                               where s.organization_id = new.organization_id and s.object_type = new.object_type and s.has_formulas));
  elsif tg_op = 'DELETE' then
    v_bump := old.field_type in ('formula', 'rollup')
              or (app.formula_input_kind(old.field_type) is not null
                  and exists (select 1 from public.computed_field_states s
                               where s.organization_id = old.organization_id and s.object_type = old.object_type and s.has_formulas));
  else
    if (old.field_type in ('formula', 'rollup') or new.field_type in ('formula', 'rollup'))
       and (new.is_active is distinct from old.is_active or new.computed is distinct from old.computed
            or new.key is distinct from old.key or new.field_type is distinct from old.field_type
            or new.object_type is distinct from old.object_type) then
      v_bump := true;
    elsif (app.formula_input_kind(old.field_type) is not null or app.formula_input_kind(new.field_type) is not null)
          and (new.is_active is distinct from old.is_active or new.key is distinct from old.key
               or new.field_type is distinct from old.field_type or new.object_type is distinct from old.object_type)
          and exists (select 1 from public.computed_field_states s
                       where s.organization_id = v_org and s.object_type in (old.object_type, new.object_type) and s.has_formulas) then
      v_bump := true;
    end if;
  end if;
  if v_bump then
    perform app.computed_state_bump(v_org, coalesce(new.object_type, old.object_type));
    if tg_op = 'UPDATE' and new.object_type is distinct from old.object_type then
      perform app.computed_state_bump(v_org, old.object_type);
    end if;
  end if;
  return null;
end;
$$;
revoke all on function app.field_definitions_computed_bump() from public, anon, authenticated;
create or replace trigger field_definitions_computed_bump after insert or update or delete on public.field_definitions
  for each row execute function app.field_definitions_computed_bump();

-- the business's time zone moves the creation day and today(): every type of the business again
create or replace function app.organizations_computed_bump() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_type text;
begin
  if new.timezone is distinct from old.timezone then
    for v_type in select s.object_type from public.computed_field_states s where s.organization_id = new.id loop
      perform app.computed_state_bump(new.id, v_type);
    end loop;
  end if;
  return null;
end;
$$;
revoke all on function app.organizations_computed_bump() from public, anon, authenticated;
create or replace trigger organizations_computed_bump after update of timezone on public.organizations
  for each row execute function app.organizations_computed_bump();

-- ----------------------------------------------------------------------------
-- Marking stored values stale (statement-level; definer: the rows are written by the server only)
-- ----------------------------------------------------------------------------
-- AFTER INSERT on leads, contacts, companies, deals (REFERENCING NEW TABLE AS n): the new records' two rows, stale
create or replace function app.computed_records_inserted() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_type text := tg_argv[0];
  v_orgs uuid[];
begin
  select array_agg(s.organization_id) into v_orgs
    from public.computed_field_states s
   where s.object_type = v_type and (s.has_formulas or s.has_rollups)
     and s.organization_id in (select distinct x.organization_id from n x);
  if v_orgs is null then
    return null;
  end if;
  if v_type = 'lead' then
    insert into public.stored_formula_values (organization_id, object_type, lead_id, stale_since)
    select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_orgs) on conflict do nothing;
    insert into public.stored_rollup_values (organization_id, object_type, lead_id, stale_since)
    select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_orgs) on conflict do nothing;
  elsif v_type = 'contact' then
    insert into public.stored_formula_values (organization_id, object_type, contact_id, stale_since)
    select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_orgs) on conflict do nothing;
    insert into public.stored_rollup_values (organization_id, object_type, contact_id, stale_since)
    select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_orgs) on conflict do nothing;
  elsif v_type = 'company' then
    insert into public.stored_formula_values (organization_id, object_type, company_id, stale_since)
    select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_orgs) on conflict do nothing;
    insert into public.stored_rollup_values (organization_id, object_type, company_id, stale_since)
    select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_orgs) on conflict do nothing;
  elsif v_type = 'deal' then
    insert into public.stored_formula_values (organization_id, object_type, deal_id, stale_since)
    select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_orgs) on conflict do nothing;
    insert into public.stored_rollup_values (organization_id, object_type, deal_id, stale_since)
    select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_orgs) on conflict do nothing;
  end if;
  return null;
end;
$$;
revoke all on function app.computed_records_inserted() from public, anon, authenticated;

-- AFTER UPDATE on leads, contacts, companies, deals (REFERENCING OLD TABLE AS o NEW TABLE AS n): a record whose formula
-- inputs changed (custom_fields; a deal's amount and expected close date) has its formula row marked. Update only.
create or replace function app.computed_records_updated() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_type text := tg_argv[0];
  v_ids uuid[];
  v_orgs uuid[];
  v_heal uuid[];
begin
  -- third delta review: any edit heals a record that missed its rows (a record inserted while the first formula or roll-up
  -- field of its type was being created): its two rows are made, stale, so the refresh works it out. Never while the
  -- business itself is going away (its cascade never meets the foreign key).
  select array_agg(s.organization_id) into v_heal
    from public.computed_field_states s
   where s.object_type = v_type and (s.has_formulas or s.has_rollups)
     and s.organization_id in (select distinct x.organization_id from n x)
     and app.org_exists(s.organization_id);
  if v_heal is not null then
    if v_type = 'lead' then
      insert into public.stored_formula_values (organization_id, object_type, lead_id, stale_since)
      select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_heal) on conflict do nothing;
      insert into public.stored_rollup_values (organization_id, object_type, lead_id, stale_since)
      select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_heal) on conflict do nothing;
    elsif v_type = 'contact' then
      insert into public.stored_formula_values (organization_id, object_type, contact_id, stale_since)
      select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_heal) on conflict do nothing;
      insert into public.stored_rollup_values (organization_id, object_type, contact_id, stale_since)
      select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_heal) on conflict do nothing;
    elsif v_type = 'company' then
      insert into public.stored_formula_values (organization_id, object_type, company_id, stale_since)
      select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_heal) on conflict do nothing;
      insert into public.stored_rollup_values (organization_id, object_type, company_id, stale_since)
      select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_heal) on conflict do nothing;
    elsif v_type = 'deal' then
      insert into public.stored_formula_values (organization_id, object_type, deal_id, stale_since)
      select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_heal) on conflict do nothing;
      insert into public.stored_rollup_values (organization_id, object_type, deal_id, stale_since)
      select x.organization_id, v_type, x.id, now() from n x where x.organization_id = any (v_heal) on conflict do nothing;
    end if;
  end if;
  select array_agg(s.organization_id) into v_orgs
    from public.computed_field_states s
   where s.object_type = v_type and s.has_formulas
     and s.organization_id in (select distinct x.organization_id from n x);
  if v_orgs is null then
    return null;
  end if;
  -- review 3: a change only to running numbers (the numbering of existing records) is not a formula input
  if v_type = 'deal' then
    select array_agg(x.id) into v_ids
      from n x join o y on y.id = x.id
      left join (select d.organization_id, array_agg(d.key) as k from public.field_definitions d
                  where d.organization_id = any (v_orgs) and d.object_type = v_type and d.field_type = 'autonumber'
                  group by d.organization_id) a on a.organization_id = x.organization_id
     where x.organization_id = any (v_orgs)
       and ((coalesce(x.custom_fields, '{}'::jsonb) - coalesce(a.k, '{}'::text[]))
              is distinct from (coalesce(y.custom_fields, '{}'::jsonb) - coalesce(a.k, '{}'::text[]))
            or x.amount_agorot is distinct from y.amount_agorot
            or x.expected_close_date is distinct from y.expected_close_date);
  else
    select array_agg(x.id) into v_ids
      from n x join o y on y.id = x.id
      left join (select d.organization_id, array_agg(d.key) as k from public.field_definitions d
                  where d.organization_id = any (v_orgs) and d.object_type = v_type and d.field_type = 'autonumber'
                  group by d.organization_id) a on a.organization_id = x.organization_id
     where x.organization_id = any (v_orgs)
       and (coalesce(x.custom_fields, '{}'::jsonb) - coalesce(a.k, '{}'::text[]))
           is distinct from (coalesce(y.custom_fields, '{}'::jsonb) - coalesce(a.k, '{}'::text[]));
  end if;
  if v_ids is not null then
    update public.stored_formula_values s set stale_since = now()
     where s.object_type = v_type and s.organization_id = any (v_orgs) and s.record_id = any (v_ids) and s.stale_since is null;
  end if;
  return null;
end;
$$;
revoke all on function app.computed_records_updated() from public, anon, authenticated;

-- mark the roll-up rows of the given parents (a business with a roll-up field of that type only); update only
create or replace function app.computed_mark_rollups(p_type text, p_orgs uuid[], p_ids uuid[]) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_orgs uuid[];
begin
  if p_ids is null or cardinality(p_ids) = 0 then
    return;
  end if;
  select array_agg(s.organization_id) into v_orgs
    from public.computed_field_states s
   where s.object_type = p_type and s.has_rollups and s.organization_id = any (p_orgs);
  if v_orgs is null then
    return;
  end if;
  update public.stored_rollup_values s set stale_since = now()
   where s.object_type = p_type and s.organization_id = any (v_orgs) and s.record_id = any (p_ids) and s.stale_since is null;
end;
$$;
revoke all on function app.computed_mark_rollups(text, uuid[], uuid[]) from public, anon, authenticated, service_role;

-- tasks (open_tasks_count of a lead, contact, company or deal): statement-level, insert (n), update (o, n), delete (o)
create or replace function app.computed_tasks_changed() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_orgs uuid[];
  v_rows jsonb;
begin
  -- review 9: nothing to do unless a business of these rows has a roll-up field
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.computed_field_states s
                    where s.has_rollups and s.organization_id in (select x.organization_id from o x)) then
      return null;
    end if;
  elsif not exists (select 1 from public.computed_field_states s
                     where s.has_rollups and s.organization_id in (select x.organization_id from n x)) then
    return null;
  end if;
  -- the rows that matter: every inserted or deleted row, and an updated row whose counted columns changed (old and new)
  if tg_op = 'INSERT' then
    select jsonb_agg(jsonb_build_object('org', x.organization_id, 'lead', x.lead_id, 'contact', x.contact_id,
                                        'company', x.company_id, 'deal', x.deal_id)) into v_rows from n x;
  elsif tg_op = 'DELETE' then
    select jsonb_agg(jsonb_build_object('org', x.organization_id, 'lead', x.lead_id, 'contact', x.contact_id,
                                        'company', x.company_id, 'deal', x.deal_id)) into v_rows from o x;
  else
    select jsonb_agg(r) into v_rows from (
      select jsonb_build_object('org', x.organization_id, 'lead', x.lead_id, 'contact', x.contact_id,
                                'company', x.company_id, 'deal', x.deal_id) as r
        from n x join o y on y.id = x.id
       where (x.status, x.deleted_at, x.lead_id, x.contact_id, x.company_id, x.deal_id)
             is distinct from (y.status, y.deleted_at, y.lead_id, y.contact_id, y.company_id, y.deal_id)
      union all
      select jsonb_build_object('org', y.organization_id, 'lead', y.lead_id, 'contact', y.contact_id,
                                'company', y.company_id, 'deal', y.deal_id)
        from n x join o y on y.id = x.id
       where (x.status, x.deleted_at, x.lead_id, x.contact_id, x.company_id, x.deal_id)
             is distinct from (y.status, y.deleted_at, y.lead_id, y.contact_id, y.company_id, y.deal_id)) q;
  end if;
  if v_rows is null then
    return null;
  end if;
  select array_agg(distinct (e ->> 'org')::uuid) into v_orgs from jsonb_array_elements(v_rows) e;
  perform app.computed_mark_rollups('lead', v_orgs, (select array_agg(distinct (e ->> 'lead')::uuid) from jsonb_array_elements(v_rows) e where e ->> 'lead' is not null));
  perform app.computed_mark_rollups('contact', v_orgs, (select array_agg(distinct (e ->> 'contact')::uuid) from jsonb_array_elements(v_rows) e where e ->> 'contact' is not null));
  perform app.computed_mark_rollups('company', v_orgs, (select array_agg(distinct (e ->> 'company')::uuid) from jsonb_array_elements(v_rows) e where e ->> 'company' is not null));
  perform app.computed_mark_rollups('deal', v_orgs, (select array_agg(distinct (e ->> 'deal')::uuid) from jsonb_array_elements(v_rows) e where e ->> 'deal' is not null));
  return null;
end;
$$;
revoke all on function app.computed_tasks_changed() from public, anon, authenticated;

-- deals (the deal roll-ups of a contact or a company): status, amount, bin, contact, company
create or replace function app.computed_deals_changed() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_orgs uuid[];
  v_rows jsonb;
begin
  -- review 9: nothing to do unless a business of these rows has a roll-up field
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.computed_field_states s
                    where s.has_rollups and s.organization_id in (select x.organization_id from o x)) then
      return null;
    end if;
  elsif not exists (select 1 from public.computed_field_states s
                     where s.has_rollups and s.organization_id in (select x.organization_id from n x)) then
    return null;
  end if;
  if tg_op = 'INSERT' then
    select jsonb_agg(jsonb_build_object('org', x.organization_id, 'contact', x.contact_id, 'company', x.company_id)) into v_rows from n x;
  elsif tg_op = 'DELETE' then
    select jsonb_agg(jsonb_build_object('org', x.organization_id, 'contact', x.contact_id, 'company', x.company_id)) into v_rows from o x;
  else
    select jsonb_agg(r) into v_rows from (
      select jsonb_build_object('org', x.organization_id, 'contact', x.contact_id, 'company', x.company_id) as r
        from n x join o y on y.id = x.id
       where (x.status, x.amount_agorot, x.deleted_at, x.contact_id, x.company_id)
             is distinct from (y.status, y.amount_agorot, y.deleted_at, y.contact_id, y.company_id)
      union all
      select jsonb_build_object('org', y.organization_id, 'contact', y.contact_id, 'company', y.company_id)
        from n x join o y on y.id = x.id
       where (x.status, x.amount_agorot, x.deleted_at, x.contact_id, x.company_id)
             is distinct from (y.status, y.amount_agorot, y.deleted_at, y.contact_id, y.company_id)) q;
  end if;
  if v_rows is null then
    return null;
  end if;
  select array_agg(distinct (e ->> 'org')::uuid) into v_orgs from jsonb_array_elements(v_rows) e;
  perform app.computed_mark_rollups('contact', v_orgs, (select array_agg(distinct (e ->> 'contact')::uuid) from jsonb_array_elements(v_rows) e where e ->> 'contact' is not null));
  perform app.computed_mark_rollups('company', v_orgs, (select array_agg(distinct (e ->> 'company')::uuid) from jsonb_array_elements(v_rows) e where e ->> 'company' is not null));
  return null;
end;
$$;
revoke all on function app.computed_deals_changed() from public, anon, authenticated;

-- contacts (a company's contacts_count; a deal's contacts_count counts deal contacts that are not in the bin)
create or replace function app.computed_contacts_changed() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_orgs uuid[];
  v_rows jsonb;
  v_binned uuid[];
begin
  -- review 9: nothing to do unless a business of these rows has a roll-up field
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.computed_field_states s
                    where s.has_rollups and s.organization_id in (select x.organization_id from o x)) then
      return null;
    end if;
  elsif not exists (select 1 from public.computed_field_states s
                     where s.has_rollups and s.organization_id in (select x.organization_id from n x)) then
    return null;
  end if;
  if tg_op = 'INSERT' then
    select jsonb_agg(jsonb_build_object('org', x.organization_id, 'company', x.company_id)) into v_rows from n x where x.company_id is not null;
  elsif tg_op = 'DELETE' then
    select jsonb_agg(jsonb_build_object('org', x.organization_id, 'company', x.company_id)) into v_rows from o x where x.company_id is not null;
  else
    select jsonb_agg(r) into v_rows from (
      select jsonb_build_object('org', x.organization_id, 'company', x.company_id) as r
        from n x join o y on y.id = x.id
       where (x.deleted_at, x.company_id) is distinct from (y.deleted_at, y.company_id) and x.company_id is not null
      union all
      select jsonb_build_object('org', y.organization_id, 'company', y.company_id)
        from n x join o y on y.id = x.id
       where (x.deleted_at, x.company_id) is distinct from (y.deleted_at, y.company_id) and y.company_id is not null) q;
    -- a contact moved into or out of the bin: the deals it is a contact of
    select array_agg(x.id) into v_binned from n x join o y on y.id = x.id where x.deleted_at is distinct from y.deleted_at;
    if v_binned is not null then
      select array_agg(distinct dc.organization_id) into v_orgs from n x
        join public.deal_contacts dc on dc.organization_id = x.organization_id and dc.contact_id = x.id
       where x.id = any (v_binned);
      if v_orgs is not null then
        perform app.computed_mark_rollups('deal', v_orgs,
          (select array_agg(distinct dc.deal_id) from n x
             join public.deal_contacts dc on dc.organization_id = x.organization_id and dc.contact_id = x.id
            where x.id = any (v_binned)));
      end if;
    end if;
  end if;
  if v_rows is null then
    return null;
  end if;
  select array_agg(distinct (e ->> 'org')::uuid) into v_orgs from jsonb_array_elements(v_rows) e;
  perform app.computed_mark_rollups('company', v_orgs, (select array_agg(distinct (e ->> 'company')::uuid) from jsonb_array_elements(v_rows) e));
  return null;
end;
$$;
revoke all on function app.computed_contacts_changed() from public, anon, authenticated;

-- deal_contacts (a deal's contacts_count)
create or replace function app.computed_deal_contacts_changed() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_orgs uuid[];
  v_ids uuid[];
begin
  -- review 9: nothing to do unless a business of these rows has a roll-up field
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.computed_field_states s
                    where s.has_rollups and s.organization_id in (select x.organization_id from o x)) then
      return null;
    end if;
  elsif not exists (select 1 from public.computed_field_states s
                     where s.has_rollups and s.organization_id in (select x.organization_id from n x)) then
    return null;
  end if;
  if tg_op = 'INSERT' then
    select array_agg(distinct x.organization_id), array_agg(distinct x.deal_id) into v_orgs, v_ids from n x;
  elsif tg_op = 'DELETE' then
    select array_agg(distinct x.organization_id), array_agg(distinct x.deal_id) into v_orgs, v_ids from o x;
  else
    -- the table has no id: a pair that is on one side only (a role change alone moves no count)
    select array_agg(distinct q.org), array_agg(distinct q.deal) into v_orgs, v_ids from (
      (select x.organization_id as org, x.deal_id as deal, x.contact_id from n x
       except select y.organization_id, y.deal_id, y.contact_id from o y)
      union all
      (select y.organization_id, y.deal_id, y.contact_id from o y
       except select x.organization_id, x.deal_id, x.contact_id from n x)) q;
  end if;
  if v_ids is not null then
    perform app.computed_mark_rollups('deal', v_orgs, v_ids);
  end if;
  return null;
end;
$$;
revoke all on function app.computed_deal_contacts_changed() from public, anon, authenticated;

-- the triggers (one per event: a statement trigger with transition tables takes one event)
create or replace trigger leads_computed_inserted after insert on public.leads
  referencing new table as n for each statement execute function app.computed_records_inserted('lead');
create or replace trigger contacts_computed_inserted after insert on public.contacts
  referencing new table as n for each statement execute function app.computed_records_inserted('contact');
create or replace trigger companies_computed_inserted after insert on public.companies
  referencing new table as n for each statement execute function app.computed_records_inserted('company');
create or replace trigger deals_computed_inserted after insert on public.deals
  referencing new table as n for each statement execute function app.computed_records_inserted('deal');
create or replace trigger leads_computed_updated after update on public.leads
  referencing old table as o new table as n for each statement execute function app.computed_records_updated('lead');
create or replace trigger contacts_computed_updated after update on public.contacts
  referencing old table as o new table as n for each statement execute function app.computed_records_updated('contact');
create or replace trigger companies_computed_updated after update on public.companies
  referencing old table as o new table as n for each statement execute function app.computed_records_updated('company');
create or replace trigger deals_computed_updated after update on public.deals
  referencing old table as o new table as n for each statement execute function app.computed_records_updated('deal');

create or replace trigger tasks_computed_rollups_ins after insert on public.tasks
  referencing new table as n for each statement execute function app.computed_tasks_changed();
create or replace trigger tasks_computed_rollups_upd after update on public.tasks
  referencing old table as o new table as n for each statement execute function app.computed_tasks_changed();
create or replace trigger tasks_computed_rollups_del after delete on public.tasks
  referencing old table as o for each statement execute function app.computed_tasks_changed();
create or replace trigger deals_computed_rollups_ins after insert on public.deals
  referencing new table as n for each statement execute function app.computed_deals_changed();
create or replace trigger deals_computed_rollups_upd after update on public.deals
  referencing old table as o new table as n for each statement execute function app.computed_deals_changed();
create or replace trigger deals_computed_rollups_del after delete on public.deals
  referencing old table as o for each statement execute function app.computed_deals_changed();
create or replace trigger contacts_computed_rollups_ins after insert on public.contacts
  referencing new table as n for each statement execute function app.computed_contacts_changed();
create or replace trigger contacts_computed_rollups_upd after update on public.contacts
  referencing old table as o new table as n for each statement execute function app.computed_contacts_changed();
create or replace trigger contacts_computed_rollups_del after delete on public.contacts
  referencing old table as o for each statement execute function app.computed_contacts_changed();
create or replace trigger deal_contacts_computed_rollups_ins after insert on public.deal_contacts
  referencing new table as n for each statement execute function app.computed_deal_contacts_changed();
create or replace trigger deal_contacts_computed_rollups_upd after update on public.deal_contacts
  referencing old table as o new table as n for each statement execute function app.computed_deal_contacts_changed();
create or replace trigger deal_contacts_computed_rollups_del after delete on public.deal_contacts
  referencing old table as o for each statement execute function app.computed_deal_contacts_changed();

-- ----------------------------------------------------------------------------
-- Reading the stored values
-- ----------------------------------------------------------------------------
-- Review HIGH 1: the computed fields are FROM-less SQL wrappers (invoker, no SET clause, so the planner inlines them; the
-- advisor's function_search_path_mutable on the eight is expected) over two definer readers. A reader never trusts the
-- row it was handed: it re-reads the record's owner and team by primary key and asks the record's own read rule (the same
-- answer as its select policy: app.can_read_record, else the HEB-08 deputy rule), so a fabricated row reads nothing.

-- the record's read rule for the caller (= its select policy), from the stored record itself
create or replace function app.stored_record_readable(p_org uuid, p_type text, p_id uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_found boolean;
begin
  if p_org is null or p_id is null then
    return false;
  end if;
  if p_type = 'lead' then
    select r.owner_id, r.team_id, true into v_owner, v_team, v_found from public.leads r where r.organization_id = p_org and r.id = p_id;
  elsif p_type = 'contact' then
    select r.owner_id, r.team_id, true into v_owner, v_team, v_found from public.contacts r where r.organization_id = p_org and r.id = p_id;
  elsif p_type = 'company' then
    select r.owner_id, r.team_id, true into v_owner, v_team, v_found from public.companies r where r.organization_id = p_org and r.id = p_id;
  elsif p_type = 'deal' then
    select r.owner_id, r.team_id, true into v_owner, v_team, v_found from public.deals r where r.organization_id = p_org and r.id = p_id;
  end if;
  if not coalesce(v_found, false) then
    return false;
  end if;
  return app.can_read_record(p_org, v_owner, v_team)
         or exists (select 1 from app.deputy_records(auth.uid(), p_type, true) d where d.organization_id = p_org and d.id = p_id);
end;
$$;
revoke all on function app.stored_record_readable(uuid, text, uuid) from public, anon;
grant execute on function app.stored_record_readable(uuid, text, uuid) to authenticated;

-- {key: value} of the record's formula fields while current, for a caller who reads the record; else null (it sorts as
-- empty and matches no value filter)
create or replace function app.stored_formula_of(p_org uuid, p_type text, p_id uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_fields jsonb;
begin
  if not app.stored_record_readable(p_org, p_type, p_id) then
    return null;
  end if;
  select s.fields into v_fields
    from public.stored_formula_values s
    join public.computed_field_states st on st.organization_id = s.organization_id and st.object_type = s.object_type
   where s.organization_id = p_org and s.object_type = p_type and s.record_id = p_id
     and s.stale_since is null and s.generation = st.generation
     and (not st.uses_today or s.computed_on = app.computed_today(p_org));
  return v_fields;
end;
$$;
revoke all on function app.stored_formula_of(uuid, text, uuid) from public, anon;
grant execute on function app.stored_formula_of(uuid, text, uuid) to authenticated;

-- {key: value} of the record's roll-ups over the whole business while current, only for a caller who sees every record of
-- the business (owner (543) ב: app.can_read_record with no owner and no team = reads_all of app.my_record_orgs(): a support
-- session, an owner or admin, or visibility 'org'); else null
create or replace function app.stored_rollup_of(p_org uuid, p_type text, p_id uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_fields jsonb;
begin
  if p_org is null or p_id is null or not app.can_read_record(p_org, null, null) then
    return null;
  end if;
  select s.fields into v_fields
    from public.stored_rollup_values s
    join public.computed_field_states st on st.organization_id = s.organization_id and st.object_type = s.object_type
   where s.organization_id = p_org and s.object_type = p_type and s.record_id = p_id
     and s.stale_since is null and s.generation = st.generation;
  return v_fields;
end;
$$;
revoke all on function app.stored_rollup_of(uuid, text, uuid) from public, anon;
grant execute on function app.stored_rollup_of(uuid, text, uuid) to authenticated;

create or replace function public.stored_formulas(public.leads) returns jsonb
language sql stable
as $$ select app.stored_formula_of($1.organization_id, 'lead', $1.id) $$;
create or replace function public.stored_formulas(public.contacts) returns jsonb
language sql stable
as $$ select app.stored_formula_of($1.organization_id, 'contact', $1.id) $$;
create or replace function public.stored_formulas(public.companies) returns jsonb
language sql stable
as $$ select app.stored_formula_of($1.organization_id, 'company', $1.id) $$;
create or replace function public.stored_formulas(public.deals) returns jsonb
language sql stable
as $$ select app.stored_formula_of($1.organization_id, 'deal', $1.id) $$;
create or replace function public.stored_rollups(public.leads) returns jsonb
language sql stable
as $$ select app.stored_rollup_of($1.organization_id, 'lead', $1.id) $$;
create or replace function public.stored_rollups(public.contacts) returns jsonb
language sql stable
as $$ select app.stored_rollup_of($1.organization_id, 'contact', $1.id) $$;
create or replace function public.stored_rollups(public.companies) returns jsonb
language sql stable
as $$ select app.stored_rollup_of($1.organization_id, 'company', $1.id) $$;
create or replace function public.stored_rollups(public.deals) returns jsonb
language sql stable
as $$ select app.stored_rollup_of($1.organization_id, 'deal', $1.id) $$;
revoke all on function public.stored_formulas(public.leads) from public, anon;
revoke all on function public.stored_formulas(public.contacts) from public, anon;
revoke all on function public.stored_formulas(public.companies) from public, anon;
revoke all on function public.stored_formulas(public.deals) from public, anon;
revoke all on function public.stored_rollups(public.leads) from public, anon;
revoke all on function public.stored_rollups(public.contacts) from public, anon;
revoke all on function public.stored_rollups(public.companies) from public, anon;
revoke all on function public.stored_rollups(public.deals) from public, anon;
grant execute on function public.stored_formulas(public.leads) to authenticated;
grant execute on function public.stored_formulas(public.contacts) to authenticated;
grant execute on function public.stored_formulas(public.companies) to authenticated;
grant execute on function public.stored_formulas(public.deals) to authenticated;
grant execute on function public.stored_rollups(public.leads) to authenticated;
grant execute on function public.stored_rollups(public.contacts) to authenticated;
grant execute on function public.stored_rollups(public.companies) to authenticated;
grant execute on function public.stored_rollups(public.deals) to authenticated;

-- Does the caller see every record of the business (owner (543) ב: the existing rule, the record policies' first branch)?
create or replace function public.computed_full_view(p_org uuid) returns boolean
language sql stable
set search_path = ''
as $$ select coalesce((select r.reads_all from app.my_record_orgs() r where r.organization_id = p_org), false) $$;
revoke all on function public.computed_full_view(uuid) from public, anon;
grant execute on function public.computed_full_view(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Numbering existing records (owner (540) ב)
-- ----------------------------------------------------------------------------
-- AFTER INSERT on field_definitions: a running number field a person who is the business's OWNER or ADMIN created
-- ((540) ב, (547) ב; app.membership_role, so never a support session, whose role is viewer), while records
-- of the type exist, reserves the first numbers for them (the counter starts after them, so a record made from now on
-- follows them) and queues the run once (unique per field).
create or replace function app.field_definitions_numbering() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_count integer;
  v_start bigint;
  v_id uuid;
  v_job uuid;
begin
  if new.field_type <> 'autonumber' or auth.uid() is null
     or coalesce(app.membership_role(new.organization_id) not in ('owner'::public.membership_role, 'admin'::public.membership_role), true) then
    return null;
  end if;
  -- review 2: sample records (USR-04) are left out, so a numbered one never stops the sample data's removal
  execute format('select count(*) from public.%I r where r.organization_id = $1
                    and not exists (select 1 from app.sample_records x where x.organization_id = $1 and x.%I = r.id)',
                 app.computed_record_table(new.object_type), app.computed_record_column(new.object_type))
    into v_count using new.organization_id;
  if coalesce(v_count, 0) = 0 then
    return null;
  end if;
  v_start := case when (new.computed ->> 'start') ~ '^[1-9][0-9]{0,8}$' then (new.computed ->> 'start')::bigint else 1 end;
  insert into app.custom_field_numbers as c (organization_id, field_id, last_number)
  values (new.organization_id, new.id, v_start + v_count - 1)
  on conflict (organization_id, field_id) do update set last_number = greatest(c.last_number, excluded.last_number);
  insert into app.computed_numberings (organization_id, field_id, object_type, requested_by, cutoff_at, next_number,
                                       reserved_last, total)
  values (new.organization_id, new.id, new.object_type, auth.uid(), now(), v_start, v_start + v_count - 1, v_count)
  on conflict (organization_id, field_id) do nothing
  returning id into v_id;
  if v_id is not null then
    v_job := app.enqueue_job(new.organization_id, 'computed.number', jsonb_build_object('numbering_id', v_id::text));
    update app.computed_numberings n set job_id = v_job where n.id = v_id;
  end if;
  return null;
end;
$$;
revoke all on function app.field_definitions_numbering() from public, anon, authenticated;
create or replace trigger field_definitions_numbering after insert on public.field_definitions
  for each row execute function app.field_definitions_numbering();

-- 021401's body, plus the lines marked FLD-12 (540): the numbering job's own write of a record that has no number yet
create or replace function app.custom_fields_computed() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_type text := tg_argv[0];
  v_field record;
  v_cf jsonb;
  v_old jsonb := '{}'::jsonb;
  v_number bigint;
  -- FLD-12 (540): '<field>:<record>', set only by public.computed_number_run, honoured only with no session
  v_numbering text := case when auth.uid() is null then coalesce(current_setting('app.computed_number', true), '') else '' end;
begin
  if not exists (select 1 from public.field_definitions d
                  where d.organization_id = new.organization_id and d.object_type = v_type
                    and d.field_type in ('formula', 'rollup', 'autonumber')) then
    return new;
  end if;
  v_cf := case when jsonb_typeof(new.custom_fields) = 'object' then new.custom_fields else '{}'::jsonb end;
  if tg_op = 'UPDATE' and jsonb_typeof(old.custom_fields) = 'object' then
    v_old := old.custom_fields;
  end if;
  for v_field in
    select d.id, d.key, d.field_type, d.is_active, d.computed
      from public.field_definitions d
     where d.organization_id = new.organization_id and d.object_type = v_type
       and d.field_type in ('formula', 'rollup', 'autonumber')
     order by d.created_at, d.id
  loop
    if v_field.field_type <> 'autonumber' then
      v_cf := v_cf - v_field.key;
    elsif tg_op = 'UPDATE' then
      -- FLD-12 (540): the numbering of existing records gives this record its number, once
      if v_numbering = v_field.id::text || ':' || new.id::text and not (v_old ? v_field.key)
         and jsonb_typeof(v_cf -> v_field.key) = 'number' then
        continue;
      end if;
      -- never changed: the stored number (or none) is put back
      v_cf := case when v_old ? v_field.key then v_cf || jsonb_build_object(v_field.key, v_old -> v_field.key)
                   else v_cf - v_field.key end;
    else
      v_cf := v_cf - v_field.key;
      if v_field.is_active then
        v_number := null;
        insert into app.custom_field_numbers as n (organization_id, field_id, last_number)
        -- a stored start that is not a whole number 1..999,999,999 counts from 1 (an insert never fails over a setting)
        values (new.organization_id, v_field.id,
                case when (v_field.computed ->> 'start') ~ '^[1-9][0-9]{0,8}$' then (v_field.computed ->> 'start')::bigint else 1 end)
        on conflict (organization_id, field_id) do update set last_number = n.last_number + 1
         where n.last_number < 999999999999
        returning n.last_number into v_number;
        if v_number is not null then
          v_cf := v_cf || jsonb_build_object(v_field.key, v_number);
        end if;
      end if;
    end if;
  end loop;
  if v_cf is distinct from new.custom_fields then
    new.custom_fields := v_cf;
  end if;
  return new;
end;
$$;
revoke all on function app.custom_fields_computed() from public, anon, authenticated;

-- Review 3: the numbering's own write keeps the record's updated_at and updated_by (named to run after every other BEFORE
-- trigger, touch_row included), so an import that was not worked on can still be undone (undo_own_import,
-- app.import_record_worked); only with no session and only for the record the setting names
create or replace function app.computed_number_keep_touch() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.uid() is null
     and coalesce(current_setting('app.computed_number', true), '') like '%:' || new.id::text then
    new := jsonb_populate_record(new, jsonb_build_object('updated_at', to_jsonb(old) -> 'updated_at',
                                                         'updated_by', to_jsonb(old) -> 'updated_by'));
  end if;
  return new;
end;
$$;
revoke all on function app.computed_number_keep_touch() from public, anon;
grant execute on function app.computed_number_keep_touch() to authenticated;
create or replace trigger leads_zzzzz_computed_number_keep before update on public.leads
  for each row execute function app.computed_number_keep_touch();
create or replace trigger contacts_zzzzz_computed_number_keep before update on public.contacts
  for each row execute function app.computed_number_keep_touch();
create or replace trigger companies_zzzzz_computed_number_keep before update on public.companies
  for each row execute function app.computed_number_keep_touch();
create or replace trigger deals_zzzzz_computed_number_keep before update on public.deals
  for each row execute function app.computed_number_keep_touch();

-- The numbering runs of a business, for its owners and admins (definer; counts and states only)
create or replace function public.computed_numbering_status(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_org is null or not app.is_admin(p_org) then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('field_id', n.field_id, 'status', n.status, 'total', n.total,
                                        'done', least(n.done, n.total), 'skipped', n.skipped, 'finished_at', n.finished_at)
                     order by n.created_at, n.id)
      from app.computed_numberings n where n.organization_id = p_org), '[]'::jsonb);
end;
$$;
revoke all on function public.computed_numbering_status(uuid) from public, anon;
grant execute on function public.computed_numbering_status(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The two job functions (service_role, the live lease only; pinned by md5 in test 424)
-- ----------------------------------------------------------------------------
-- One batch of a numbering run: {status: done | more | wait} or {refused: stale | invalid | gone | replaced}
create or replace function public.computed_number_run(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_run app.computed_numberings;
  v_field public.field_definitions;
  v_table text;
  v_batch constant integer := 200;
  v_rec record;
  v_number bigint;
  v_rows integer;
  v_seen integer := 0;
  v_given integer := 0;
  v_skipped integer := 0;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'computed.number' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('computed.number', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  select * into v_run from app.computed_numberings n
   where n.id = (v_job.payload ->> 'numbering_id')::uuid and n.organization_id = v_job.organization_id for update;
  if v_run.id is null then
    return jsonb_build_object('refused', 'gone');
  end if;
  if v_run.job_id is distinct from v_job.id then
    return jsonb_build_object('refused', 'replaced');
  end if;
  if v_run.status = 'done' then
    return jsonb_build_object('status', 'done');
  end if;
  select * into v_field from public.field_definitions d
   where d.organization_id = v_run.organization_id and d.id = v_run.field_id and d.field_type = 'autonumber';
  if v_field.id is null or not app.org_exists(v_run.organization_id) then
    return jsonb_build_object('refused', 'gone');
  end if;
  -- a business that cannot write (deleted, suspended, cancelled, read-only), or a field switched off (review 10), waits;
  -- nothing is numbered meanwhile
  if not app.org_writable(v_run.organization_id) or not v_field.is_active then
    update app.jobs j set next_run_at = now() + interval '1 hour' where j.id = v_job.id;
    return jsonb_build_object('status', 'wait');
  end if;
  if not app.computed_take_work(v_run.organization_id, 0) then
    update app.jobs j set next_run_at = date_trunc('minute', now()) + interval '1 minute' where j.id = v_job.id;
    return jsonb_build_object('status', 'wait');
  end if;
  update app.computed_numberings n set status = 'running', started_at = coalesce(n.started_at, now()) where n.id = v_run.id;

  v_table := app.computed_record_table(v_run.object_type);
  -- the server's own write (as the server: no session); the outbox marks it as an automation's, so no automation runs on it
  perform set_config('app.automation_running', 'on', true);
  for v_rec in execute format(
    'select r.id, r.created_at from public.%I r
      where r.organization_id = $1 and r.created_at <= $2 and not (coalesce(r.custom_fields, ''{}''::jsonb) ? $3)
        and ($4::timestamptz is null or (r.created_at, r.id) > ($4, $5))
        -- review 2: never a sample record (USR-04 removes only untouched ones)
        and not exists (select 1 from app.sample_records x where x.organization_id = $1 and x.%I = r.id)
      order by r.created_at, r.id
      limit $6
      for update skip locked', v_table, app.computed_record_column(v_run.object_type))
    using v_run.organization_id, v_run.cutoff_at, v_field.key, v_run.cursor_created_at, v_run.cursor_id, v_batch
  loop
    v_seen := v_seen + 1;
    v_run.cursor_created_at := v_rec.created_at;
    v_run.cursor_id := v_rec.id;
    -- review 4: one record's failure skips that record only (its own savepoint); it is counted in the second walk
    begin
      -- the reserved numbers first, then (a record the count at creation did not see) the counter
      if v_run.next_number <= v_run.reserved_last then
        v_number := v_run.next_number;
        v_run.next_number := v_run.next_number + 1;
      else
        v_number := null;
        update app.custom_field_numbers c set last_number = c.last_number + 1
         where c.organization_id = v_run.organization_id and c.field_id = v_run.field_id and c.last_number < 999999999999
        returning c.last_number into v_number;
      end if;
      if v_number is not null then
        perform set_config('app.computed_number', v_run.field_id::text || ':' || v_rec.id::text, true);
        execute format('update public.%I r set custom_fields = coalesce(r.custom_fields, ''{}''::jsonb) || jsonb_build_object($3::text, $4::bigint)
                         where r.organization_id = $1 and r.id = $2 and not (coalesce(r.custom_fields, ''{}''::jsonb) ? $3)', v_table)
          using v_run.organization_id, v_rec.id, v_field.key, v_number;
        get diagnostics v_rows = row_count;
        v_given := v_given + v_rows;
      end if;
    exception when others then
      if v_run.phase = 2 then
        v_skipped := v_skipped + 1;
      end if;
      raise warning 'computed numbering skipped a record (%): %', v_run.organization_id, sqlstate;
    end;
  end loop;
  perform set_config('app.computed_number', '', true);
  perform set_config('app.automation_running', '', true);
  perform app.computed_take_work(v_run.organization_id, v_seen);

  update app.computed_numberings n
     set next_number = v_run.next_number, done = n.done + v_given, skipped = n.skipped + v_skipped,
         cursor_created_at = v_run.cursor_created_at, cursor_id = v_run.cursor_id
   where n.id = v_run.id;
  if v_seen < v_batch then
    if v_run.phase = 1 then
      -- one more walk from the start: a record a person's write held, or one committed after the cursor passed it
      update app.computed_numberings n set phase = 2, cursor_created_at = null, cursor_id = null where n.id = v_run.id;
    else
      update app.computed_numberings n set status = 'done', finished_at = now() where n.id = v_run.id;
      return jsonb_build_object('status', 'done');
    end if;
  end if;
  -- the next batch after other businesses' turns
  update app.jobs j set next_run_at = now() where j.id = v_job.id;
  return jsonb_build_object('status', 'more');
end;
$$;
revoke all on function public.computed_number_run(uuid, uuid) from public, anon, authenticated;
grant execute on function public.computed_number_run(uuid, uuid) to service_role;

-- One batch of a type's refresh: {status: done | more | wait} or {refused: stale | invalid | gone | replaced}
create or replace function public.computed_refresh_run(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_state public.computed_field_states;
  v_org uuid;
  v_type text;
  v_table text;
  v_col text;
  v_today date;
  v_made integer := 0;
  v_rows integer;
  v_inserted integer;
  v_ids uuid[];
  v_formula_ids uuid[];
  v_rollup_ids uuid[];
  v_values jsonb;
  v_formula_keys text[];
  v_rollup_keys text[];
  v_batch constant integer := 200;
  v_make constant integer := 500;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'computed.refresh' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('computed.refresh', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  v_org := v_job.organization_id;
  v_type := v_job.payload ->> 'object_type';
  if not app.org_exists(v_org) then
    return jsonb_build_object('refused', 'gone');
  end if;
  select * into v_state from public.computed_field_states s where s.organization_id = v_org and s.object_type = v_type for update;
  if v_state.id is null then
    return jsonb_build_object('refused', 'gone');
  end if;
  if v_state.job_id is distinct from v_job.id then
    return jsonb_build_object('refused', 'replaced');
  end if;
  v_today := app.computed_today(v_org);
  -- no formula or roll-up field left: nothing is current (the generation moved on), nothing to work out
  if not (v_state.has_formulas or v_state.has_rollups) then
    update public.computed_field_states s
       set rows_generation = s.generation, refreshed_generation = s.generation, refreshed_on = v_today, updated_at = now()
     where s.id = v_state.id;
    return jsonb_build_object('status', 'done');
  end if;
  if not app.computed_take_work(v_org, 0) then
    update app.jobs j set next_run_at = date_trunc('minute', now()) + interval '1 minute' where j.id = v_job.id;
    return jsonb_build_object('status', 'wait');
  end if;
  v_table := app.computed_record_table(v_type);
  v_col := app.computed_record_column(v_type);

  -- (1) the rows of records that have none (records older than the first formula or roll-up field). Review 5: a keyset
  -- walk by id (the cursor kept in the state row), so each batch is one index range of (organization_id, id)
  if v_state.rows_generation < v_state.generation then
    execute format('select array_agg(q.id order by q.id) from (select r.id from public.%I r
                     where r.organization_id = $1 and ($2::uuid is null or r.id > $2) order by r.id limit $3) q', v_table)
      into v_ids using v_org, v_state.rows_cursor, v_make;
    v_made := coalesce(cardinality(v_ids), 0);
    -- delta review A: the cap counts only the rows really made, never the ids walked past
    v_rows := 0;
    if v_made > 0 then
      execute format('insert into public.stored_formula_values (organization_id, object_type, %1$I, stale_since)
                      select $1, $2, x, now() from unnest($3::uuid[]) x on conflict do nothing', v_col)
        using v_org, v_type, v_ids;
      get diagnostics v_rows = row_count;
      execute format('insert into public.stored_rollup_values (organization_id, object_type, %1$I, stale_since)
                      select $1, $2, x, now() from unnest($3::uuid[]) x on conflict do nothing', v_col)
        using v_org, v_type, v_ids;
      get diagnostics v_inserted = row_count;
      v_rows := greatest(v_rows, v_inserted);
    end if;
    if v_made < v_make and v_state.rows_pass = 1 then
      -- delta review B: one more walk from the start
      update public.computed_field_states s set rows_pass = 2, rows_cursor = null, updated_at = now() where s.id = v_state.id;
    elsif v_made < v_make then
      update public.computed_field_states s
         set rows_generation = v_state.generation, rows_cursor = null, rows_pass = 1, updated_at = now() where s.id = v_state.id;
    else
      update public.computed_field_states s set rows_cursor = v_ids[cardinality(v_ids)], updated_at = now() where s.id = v_state.id;
    end if;
    -- third delta review: a tenth of the ids walked counts too, so one business's walk cannot take every minute's pass
    perform app.computed_take_work(v_org, greatest(v_rows, v_made / 10));
    update app.jobs j set next_run_at = now() where j.id = v_job.id;
    return jsonb_build_object('status', 'more');
  end if;

  -- (2) up to 200 records whose stored values are not current; rows another transaction holds wait for the next batch
  select array_agg(s.record_id) into v_formula_ids from (
    select s.record_id from public.stored_formula_values s
     where s.organization_id = v_org and s.object_type = v_type
       and (s.stale_since is not null or s.generation <> v_state.generation
            or (v_state.uses_today and s.computed_on is distinct from v_today))
     order by s.record_id
     limit v_batch
     for update skip locked) s;
  select array_agg(s.record_id) into v_rollup_ids from (
    select s.record_id from public.stored_rollup_values s
     where s.organization_id = v_org and s.object_type = v_type
       and (s.stale_since is not null or s.generation <> v_state.generation
            or s.record_id = any (coalesce(v_formula_ids, '{}')))
     order by s.record_id
     limit v_batch
     for update skip locked) s;
  select array_agg(distinct x) into v_ids
    from (select x from (select unnest(coalesce(v_formula_ids, '{}')) as x
                         union select unnest(coalesce(v_rollup_ids, '{}'))) u order by x limit v_batch) q;

  if v_ids is null then
    -- done only when nothing is left, held rows included
    if exists (select 1 from public.stored_formula_values s
                where s.organization_id = v_org and s.object_type = v_type
                  and (s.stale_since is not null or s.generation <> v_state.generation
                       or (v_state.uses_today and s.computed_on is distinct from v_today)))
       or exists (select 1 from public.stored_rollup_values s
                   where s.organization_id = v_org and s.object_type = v_type
                     and (s.stale_since is not null or s.generation <> v_state.generation)) then
      update app.jobs j set next_run_at = now() + interval '30 seconds' where j.id = v_job.id;
      return jsonb_build_object('status', 'wait');
    end if;
    update public.computed_field_states s
       set refreshed_generation = v_state.generation, refreshed_on = v_today, updated_at = now()
     where s.id = v_state.id;
    return jsonb_build_object('status', 'done');
  end if;

  -- the very values the cards read; run as the definer's owner, so a roll-up counts every linked row of the business
  v_values := public.computed_field_values(v_org, v_type, v_ids);
  select coalesce(array_agg(d.key) filter (where d.field_type = 'formula'), '{}'),
         coalesce(array_agg(d.key) filter (where d.field_type = 'rollup'), '{}')
    into v_formula_keys, v_rollup_keys
    from public.field_definitions d
   where d.organization_id = v_org and d.object_type = v_type and d.is_active and d.field_type in ('formula', 'rollup');

  update public.stored_formula_values s
     set fields = coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(coalesce(v_values -> s.record_id::text, '{}'::jsonb)) e
                             where e.key = any (v_formula_keys)), '{}'::jsonb),
         generation = v_state.generation, computed_on = v_today, stale_since = null, refreshed_at = now()
   where s.organization_id = v_org and s.object_type = v_type and s.record_id = any (coalesce(v_formula_ids, '{}'))
     and s.record_id = any (v_ids);
  update public.stored_rollup_values s
     set fields = coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(coalesce(v_values -> s.record_id::text, '{}'::jsonb)) e
                             where e.key = any (v_rollup_keys)), '{}'::jsonb),
         generation = v_state.generation, stale_since = null, refreshed_at = now()
   where s.organization_id = v_org and s.object_type = v_type and s.record_id = any (coalesce(v_rollup_ids, '{}'))
     and s.record_id = any (v_ids);
  perform app.computed_take_work(v_org, cardinality(v_ids));
  update app.jobs j set next_run_at = now() where j.id = v_job.id;
  return jsonb_build_object('status', 'more');
end;
$$;
revoke all on function public.computed_refresh_run(uuid, uuid) from public, anon, authenticated;
grant execute on function public.computed_refresh_run(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- The sweep (pg_cron 'crm-computed-fields', every minute)
-- ----------------------------------------------------------------------------
-- A job of the state or run is live while queued, running or waiting for a retry; a job that died is queued again an hour
-- after it ended (never a burst of failing jobs)
create or replace function app.computed_job_open(p_job uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from app.jobs j
                  where j.id = p_job
                    and (j.status in ('queued', 'running', 'failed')
                         or (j.status = 'dead' and j.finished_at > now() - interval '1 hour')))
$$;
revoke all on function app.computed_job_open(uuid) from public, anon, authenticated, service_role;

create or replace function app.queue_computed_jobs(p_limit integer default null) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 500), 0), 500);
  v_queued integer := 0;
  v_row record;
  v_job uuid;
begin
  -- one run at a time
  if not pg_try_advisory_xact_lock(hashtextextended('computed_jobs_queue', 0)) then
    return 0;
  end if;
  -- numbering runs whose job is gone (the run itself never starts twice: the numbered records stay numbered)
  for v_row in
    select n.id, n.organization_id from app.computed_numberings n
      join public.organizations o on o.id = n.organization_id and o.deleted_at is null
     where n.status in ('queued', 'running') and not app.computed_job_open(n.job_id)
     order by n.created_at, n.id
  loop
    exit when v_queued >= v_limit;
    begin
      v_job := app.enqueue_job(v_row.organization_id, 'computed.number', jsonb_build_object('numbering_id', v_row.id::text));
      update app.computed_numberings n set job_id = v_job where n.id = v_row.id;
      v_queued := v_queued + 1;
    exception when others then
      raise warning 'computed numbering not queued (%): %', v_row.organization_id, sqlstate;
    end;
  end loop;
  -- record types with work and no live job
  for v_row in
    select s.id, s.organization_id, s.object_type from public.computed_field_states s
      join public.organizations o on o.id = s.organization_id and o.deleted_at is null
     where not app.computed_job_open(s.job_id)
       and (s.rows_generation < s.generation or s.refreshed_generation < s.generation
            or (s.has_formulas and s.uses_today and s.refreshed_on is distinct from app.computed_today(s.organization_id))
            or (s.has_formulas and exists (select 1 from public.stored_formula_values f
                                            where f.organization_id = s.organization_id and f.object_type = s.object_type
                                              and f.stale_since is not null))
            or (s.has_rollups and exists (select 1 from public.stored_rollup_values r
                                           where r.organization_id = s.organization_id and r.object_type = s.object_type
                                             and r.stale_since is not null)))
     order by s.updated_at, s.id
  loop
    exit when v_queued >= v_limit;
    begin
      v_job := app.enqueue_job(v_row.organization_id, 'computed.refresh', jsonb_build_object('object_type', v_row.object_type));
      update public.computed_field_states s set job_id = v_job, updated_at = now() where s.id = v_row.id;
      v_queued := v_queued + 1;
    exception when others then
      raise warning 'computed refresh not queued (%): %', v_row.organization_id, sqlstate;
    end;
  end loop;
  return v_queued;
end;
$$;
revoke all on function app.queue_computed_jobs(integer) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-computed-fields', '* * * * *', 'select app.queue_computed_jobs();');
  end if;
end;
$$;

-- the business's existing computed fields: a state row each (generation 1; the sweep queues the first refresh)
do $$
declare
  v_row record;
begin
  for v_row in
    select distinct d.organization_id, d.object_type from public.field_definitions d
     where d.field_type in ('formula', 'rollup')
       and not exists (select 1 from public.computed_field_states s
                        where s.organization_id = d.organization_id and s.object_type = d.object_type)
  loop
    perform app.computed_state_bump(v_row.organization_id, v_row.object_type);
  end loop;
end;
$$;

notify pgrst, 'reload schema';
