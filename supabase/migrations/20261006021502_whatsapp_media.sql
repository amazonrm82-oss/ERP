-- =============================================================================
-- WA-05: inbound WhatsApp media (images, documents, voice notes, stickers, videos) and locations
-- =============================================================================
-- Owner, 15 December 2026, answer (769) א (DECISIONS.md): a NEW use of the service key, under hard rule 5's conditions: the
-- OPS-04 worker downloads an inbound media item from Meta and keeps it ONLY as a file of the record the message belongs to,
-- inside the business's storage quota (storage_gb, app.files_storage_used), of a type in ALLOWED_TYPES
-- (app.file_allowed_types()) only; database tests; an independent review; its own "In use" line in CLAUDE.md.
--
-- * public.whatsapp_inbound (021498's body; the only change: the text row's id is kept and app.whatsapp_inbound_extras is
--   called right after it is written, inside the entry's own block) hands each media item and location to
--   app.whatsapp_inbound_extras (definer, no grants), which never fails the entry (only a lock conflict is raised again,
--   so Meta's post is retried as before):
--   - a location keeps its point on the text row (whatsapp_messages.latitude / longitude; the place's name and address
--     arrive as the body from the webhook's parser);
--   - a media item (types image, audio, video, document, sticker) with Meta's media id: the type Meta declares, folded
--     (lower case, no parameters), must be one of app.file_allowed_types(), else the row is marked not stored with code
--     `type` and nothing is downloaded (voice notes and videos are not on that list today: owner question 774);
--     at most app.whatsapp_media_daily_limit() (500) media a business a UTC day (`daily_limit`); and only while a worker
--     asked for the kind in the last day (else `unavailable`, as other kinds queue only while a worker serves them). Then
--     one row in app.whatsapp_media (no grants: Meta's media id, the declared type and file name) and one OPS-04 job
--     `whatsapp.media` with payload {media_row_id} only; the text row is marked pending.
-- * The worker (src/features/jobs/run-server.ts, same route and secret) claims `whatsapp.media` in its own pass and calls
--   with the service key only:
--   - public.whatsapp_media_claim(job, lease) (service_role, the live lease; job row, then media row, then text row): judges
--     again the row (pending, its text row still there), the business (app.org_takes_leads, as the webhook), the plan key
--     `whatsapp_inbox`, the record the text row names NOW (a merge or a conversion may have moved it; in the bin =
--     `record_gone`), the connection the message came in on (live, verified, with a stored token; else `connection`) and
--     room in the storage quota; mints a new path `<org>/<uuid>` for this lease (an earlier lease's path goes to the
--     orphan cleanup) and answers {media_id, mime, phone_number_id, integration_id, secret, path, max_bytes} (the secret's
--     ciphertext only, opened in memory, INT-02) or {refused}.
--   - public.whatsapp_media_record(job, lease, outcome, size, mime, code) (service_role, the same lease): outcome
--     `uploaded` keeps a files row ONLY after the object at the answered path is there with exactly the stated size and
--     type, the type is allowed, the size is 1..25 MB and the quota (taken under files_before_insert's own lock) has room;
--     the row is a record file of the text row's lead or contact (no uploader, confirmed), linked from
--     whatsapp_messages.media_file_id; `not_stored` (codes type|size|gone|provider) and a `retry` on the last try end the
--     row not stored; an unused path always goes to the orphan cleanup (app.quote_pdf_abandon).
-- * The file follows every rule of a record file: read by whoever reads the record (files_select), removed with it (purge,
--   erasure, retention cascade), counted in the quota, deletable like any record file (whatsapp_messages.media_file_id is
--   then emptied by its foreign key). A media row and its job hold ids and codes only.
-- * pg_cron crm-whatsapp-media-sweep (app.sweep_whatsapp_media, hourly at :23 but 02:23, RVW-152's spread): a row still pending whose job ended or
--   died, or older than 2 days, ends not stored (`expired`) and its path goes to the orphan cleanup.
-- * app.job_kinds() and app.job_payload_ok() gain the kind (021483's and 021498's bodies plus one entry and one branch).
--
-- New check constraints and the foreign key are added NOT VALID here and validated in the next migration (RVW-136). No
-- destructive statement, no row removal; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The text row: the media's state and the location's point (clients read them through the table's select grant)
-- ----------------------------------------------------------------------------
alter table public.whatsapp_messages add column if not exists media_state text;
alter table public.whatsapp_messages add column if not exists media_code text;
alter table public.whatsapp_messages add column if not exists media_file_id uuid;
alter table public.whatsapp_messages add column if not exists latitude numeric(9, 6);
alter table public.whatsapp_messages add column if not exists longitude numeric(9, 6);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'whatsapp_messages_media_shape') then
    alter table public.whatsapp_messages add constraint whatsapp_messages_media_shape check (
      (media_state is null and media_code is null and media_file_id is null)
      or (media_state = 'pending' and media_code is null and media_file_id is null)
      -- a stored file a person removed later leaves the state with no file
      or (media_state = 'stored' and media_code is null)
      or (media_state = 'not_stored' and media_file_id is null
          and media_code in ('type', 'size', 'quota', 'gone', 'provider', 'connection', 'record_gone', 'feature_off',
                             'daily_limit', 'unavailable', 'expired'))) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'whatsapp_messages_location_shape') then
    alter table public.whatsapp_messages add constraint whatsapp_messages_location_shape check (
      (latitude is null and longitude is null)
      or (latitude between -90 and 90 and longitude between -180 and 180)) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'whatsapp_messages_media_file_fk') then
    alter table public.whatsapp_messages add constraint whatsapp_messages_media_file_fk foreign key (organization_id, media_file_id)
      references public.files (organization_id, id) on delete set null (media_file_id) not valid;
  end if;
end;
$$;
-- full, so it also covers the foreign key (test 130)
create index if not exists whatsapp_messages_media_file_idx on public.whatsapp_messages (organization_id, media_file_id);

-- ----------------------------------------------------------------------------
-- The media rows (schema app: RLS on, no grants; ids and codes only)
-- ----------------------------------------------------------------------------
create table if not exists app.whatsapp_media (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  whatsapp_message_id uuid not null,
  integration_id      uuid,
  media_id            text not null check (media_id ~ '^[!-~]{1,200}$'),
  declared_mime       text not null check (char_length(declared_mime) between 1 and 120),
  declared_name       text check (declared_name is null or char_length(declared_name) between 1 and 150),
  message_type        text not null check (message_type in ('image', 'audio', 'video', 'document', 'sticker')),
  job_id              uuid,
  lease_id            uuid,
  upload_path         text,
  state               text not null default 'pending' check (state in ('pending', 'stored', 'not_stored')),
  code                text,
  created_at          timestamptz not null default now(),
  done_at             timestamptz,
  constraint whatsapp_media_message_unique unique (organization_id, whatsapp_message_id),
  constraint whatsapp_media_message_fk foreign key (organization_id, whatsapp_message_id)
    references public.whatsapp_messages (organization_id, id) on delete cascade,
  constraint whatsapp_media_integration_fk foreign key (organization_id, integration_id)
    references public.integrations (organization_id, id) on delete set null (integration_id)
);
create index if not exists whatsapp_media_integration_idx on app.whatsapp_media (organization_id, integration_id);
create index if not exists whatsapp_media_day_idx on app.whatsapp_media (organization_id, created_at);
create index if not exists whatsapp_media_pending_idx on app.whatsapp_media (created_at) where state = 'pending';
alter table app.whatsapp_media enable row level security;
revoke all on app.whatsapp_media from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Closed lists and limits
-- ----------------------------------------------------------------------------
-- the message types that carry a media item
create or replace function app.whatsapp_media_types() returns text[]
language sql immutable
set search_path = ''
as $$ select array['image', 'audio', 'video', 'document', 'sticker']::text[] $$;
revoke all on function app.whatsapp_media_types() from public, anon, authenticated, service_role;

-- at most this many media items a business a UTC day are downloaded
create or replace function app.whatsapp_media_daily_limit() returns integer
language sql immutable
set search_path = ''
as $$ select 500 $$;
revoke all on function app.whatsapp_media_daily_limit() from public, anon, authenticated, service_role;

-- the largest file kept (a record file's own bound, app.file_upload_problem)
create or replace function app.whatsapp_media_max_bytes() returns bigint
language sql immutable
set search_path = ''
as $$ select 26214400::bigint $$;
revoke all on function app.whatsapp_media_max_bytes() from public, anon, authenticated, service_role;

-- a type as Meta or Storage writes it, folded: lower case, without parameters (`audio/ogg; codecs=opus` = `audio/ogg`)
create or replace function app.whatsapp_media_mime(p_value text) returns text
language sql immutable
set search_path = ''
as $$
  select case when v ~ '^[a-z0-9][a-z0-9.+-]{0,60}/[a-z0-9][a-z0-9.+-]{0,60}$' then v end
    from (select lower(btrim(split_part(coalesce(p_value, ''), ';', 1))) as v) x
$$;
revoke all on function app.whatsapp_media_mime(text) from public, anon, authenticated, service_role;

-- the file's name: a document's own name (no path separator, no control character, at most 150), else the kind and time
create or replace function app.whatsapp_media_file_name(p_type text, p_declared text, p_mime text, p_at timestamptz,
                                                        p_zone text) returns text
language sql immutable
set search_path = ''
as $$
  select coalesce(
    nullif(btrim(left(translate(coalesce(p_declared, ''), '/\', '__'), 150)), ''),
    'WhatsApp ' || case p_type when 'image' then 'תמונה' when 'sticker' then 'מדבקה' when 'audio' then 'הודעה קולית'
                               when 'video' then 'סרטון' else 'מסמך' end
      || ' ' || to_char(p_at at time zone p_zone, 'YYYY-MM-DD HH24-MI')
      || coalesce('.' || case p_mime
           when 'image/jpeg' then 'jpg' when 'image/png' then 'png' when 'image/gif' then 'gif' when 'image/webp' then 'webp'
           when 'image/heic' then 'heic' when 'application/pdf' then 'pdf' when 'text/plain' then 'txt' when 'text/csv' then 'csv'
           when 'application/msword' then 'doc'
           when 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' then 'docx'
           when 'application/vnd.ms-excel' then 'xls'
           when 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' then 'xlsx'
           when 'application/vnd.ms-powerpoint' then 'ppt'
           when 'application/vnd.openxmlformats-officedocument.presentationml.presentation' then 'pptx'
           when 'application/zip' then 'zip' end, ''))
$$;
revoke all on function app.whatsapp_media_file_name(text, text, text, timestamptz, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The job kind and its payload (ids only)
-- ----------------------------------------------------------------------------
create or replace function app.job_kinds() returns text[]
language sql immutable
set search_path = ''
as $$ select array['message.send', 'import.run', 'export.run', 'digest.send', 'report.send', 'invite.send', 'invoice.issue',
                   'payment_link.create', 'payment_link.refund', 'signup.send', 'billing.charge',
                   'documents.pull', 'documents.import', 'waitlist.send', 'billing.notice',
                   'computed.refresh', 'computed.number', 'webhook.deliver', 'ai.step', 'whatsapp.media']::text[] $$;
revoke all on function app.job_kinds() from public, anon, authenticated;

insert into app.job_kind_seen (kind) select k from unnest(app.job_kinds()) k on conflict (kind) do nothing;

-- app.job_payload_ok: 021498's body plus one branch, exactly {media_row_id} for whatsapp.media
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
    else false
  end
$function$;
revoke all on function app.job_payload_ok(text, jsonb) from public, anon, authenticated;


-- ----------------------------------------------------------------------------
-- Ending a media row (internal): the row, its text row while still pending, and an unused path to the orphan cleanup
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_media_end(p_row uuid, p_code text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row app.whatsapp_media;
begin
  update app.whatsapp_media m set state = 'not_stored', code = p_code, done_at = now()
   where m.id = p_row and m.state = 'pending'
  returning * into v_row;
  if v_row.id is null then
    return;
  end if;
  if v_row.upload_path is not null then
    perform app.quote_pdf_abandon(v_row.organization_id, v_row.upload_path);
  end if;
  update public.whatsapp_messages w set media_state = 'not_stored', media_code = p_code
   where w.organization_id = v_row.organization_id and w.id = v_row.whatsapp_message_id and w.media_state = 'pending';
end;
$$;
revoke all on function app.whatsapp_media_end(uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The webhook's step after a text row is written (called only by public.whatsapp_inbound, inside the entry's block)
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_inbound_extras(p_org uuid, p_integration uuid, p_wm uuid, p_type text, p_item jsonb)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_media jsonb;
  v_id text;
  v_mime text;
  v_lat numeric;
  v_lng numeric;
  v_code text;
  v_row uuid;
  v_job uuid;
  v_state text;
begin
  if p_org is null or p_wm is null or jsonb_typeof(p_item) is distinct from 'object' then
    return;
  end if;
  begin
    -- a location: its point (its name and address came as the body)
    if p_type = 'location' then
      if jsonb_typeof(p_item -> 'location') = 'object'
         and jsonb_typeof(p_item -> 'location' -> 'latitude') = 'number'
         and jsonb_typeof(p_item -> 'location' -> 'longitude') = 'number' then
        v_lat := (p_item -> 'location' ->> 'latitude')::numeric;
        v_lng := (p_item -> 'location' ->> 'longitude')::numeric;
        if v_lat between -90 and 90 and v_lng between -180 and 180 then
          update public.whatsapp_messages w set latitude = v_lat, longitude = v_lng
           where w.organization_id = p_org and w.id = p_wm;
        end if;
      end if;
      return;
    end if;

    if not (coalesce(p_type, '') = any (app.whatsapp_media_types())) or jsonb_typeof(p_item -> 'media') is distinct from 'object' then
      return;
    end if;
    v_media := p_item -> 'media';
    v_id := btrim(coalesce(v_media ->> 'id', ''));
    if v_id !~ '^[!-~]{1,200}$' then
      return;
    end if;
    v_mime := app.whatsapp_media_mime(v_media ->> 'mime_type');
    -- (769) א: ALLOWED_TYPES only, judged before anything is downloaded
    if v_mime is null or not (v_mime = any (app.file_allowed_types())) then
      v_code := 'type';
    elsif (select count(*) from app.whatsapp_media m
            where m.organization_id = p_org
              and m.created_at >= (date_trunc('day', now() at time zone 'UTC') at time zone 'UTC')) >= app.whatsapp_media_daily_limit() then
      v_code := 'daily_limit';
    -- queued only while a worker serves the kind (as the other kinds): a job no worker takes would only wait for nothing
    elsif not exists (select 1 from app.job_kind_seen s
                       where s.kind = 'whatsapp.media' and s.last_claimed_at > now() - interval '1 day') then
      v_code := 'unavailable';
    end if;
    if v_code is not null then
      update public.whatsapp_messages w set media_state = 'not_stored', media_code = v_code
       where w.organization_id = p_org and w.id = p_wm;
      return;
    end if;

    insert into app.whatsapp_media (organization_id, whatsapp_message_id, integration_id, media_id, declared_mime, declared_name,
                                    message_type)
    values (p_org, p_wm, p_integration, v_id, v_mime, app.whatsapp_text(v_media -> 'filename', 150), p_type)
    returning id into v_row;
    v_job := app.enqueue_job(p_org, 'whatsapp.media', jsonb_build_object('media_row_id', v_row));
    update app.whatsapp_media m set job_id = v_job where m.id = v_row;
    update public.whatsapp_messages w set media_state = 'pending'
     where w.organization_id = p_org and w.id = p_wm;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    -- a lock conflict fails the entry, so Meta's post is tried again; anything else keeps the message without its media
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'whatsapp media not noted (%): %', p_org, v_state;
  end;
end;
$$;
revoke all on function app.whatsapp_inbound_extras(uuid, uuid, uuid, text, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The worker's two calls (service_role, the job's live lease)
-- ----------------------------------------------------------------------------
-- the job of the lease, locked; null when the lease is not live
create or replace function app.whatsapp_media_job(p_job uuid, p_lease uuid) returns app.jobs
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'whatsapp.media' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() or not app.job_payload_ok('whatsapp.media', v_job.payload) then
    return null;
  end if;
  return v_job;
end;
$$;
revoke all on function app.whatsapp_media_job(uuid, uuid) from public, anon, authenticated, service_role;

-- why the row cannot be stored now (null = it can): the business, the plan key, the record the text row names now
create or replace function app.whatsapp_media_refusal(p_row app.whatsapp_media, p_wm public.whatsapp_messages) returns text
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not coalesce(app.org_takes_leads(p_row.organization_id), false)
     or not coalesce(app.org_has_feature(p_row.organization_id, 'whatsapp_inbox'), false) then
    return 'feature_off';
  end if;
  if (p_wm.lead_id is not null and not exists (select 1 from public.leads l
                                                where l.organization_id = p_wm.organization_id and l.id = p_wm.lead_id
                                                  and l.deleted_at is null))
     or (p_wm.contact_id is not null and not exists (select 1 from public.contacts c
                                                      where c.organization_id = p_wm.organization_id and c.id = p_wm.contact_id
                                                        and c.deleted_at is null)) then
    return 'record_gone';
  end if;
  return null;
end;
$$;
revoke all on function app.whatsapp_media_refusal(app.whatsapp_media, public.whatsapp_messages) from public, anon, authenticated, service_role;

create or replace function public.whatsapp_media_claim(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_row app.whatsapp_media;
  v_wm public.whatsapp_messages;
  v_code text;
  v_number text;
  v_secret text;
  v_path text;
begin
  v_job := app.whatsapp_media_job(p_job, p_lease);
  if v_job.id is null then
    return jsonb_build_object('refused', 'stale');
  end if;
  select * into v_row from app.whatsapp_media m
   where m.id = (v_job.payload ->> 'media_row_id')::uuid and m.organization_id = v_job.organization_id
   for update;
  -- the text row went with its record (purge, erasure): its media row with it
  if v_row.id is null then
    return jsonb_build_object('refused', 'gone');
  end if;
  if v_row.job_id is distinct from v_job.id then
    return jsonb_build_object('refused', 'invalid');
  end if;
  if v_row.state <> 'pending' then
    return jsonb_build_object('refused', 'finished');
  end if;
  select * into v_wm from public.whatsapp_messages w
   where w.organization_id = v_row.organization_id and w.id = v_row.whatsapp_message_id
   for update;
  v_code := app.whatsapp_media_refusal(v_row, v_wm);
  if v_code is null then
    -- the connection the message came in on: live, verified, with its stored token
    select i.external_id, s.ciphertext into v_number, v_secret
      from public.integrations i
      join app.integration_secrets s on s.organization_id = i.organization_id and s.integration_id = i.id
     where i.organization_id = v_row.organization_id and i.id = v_row.integration_id and i.provider = 'whatsapp_cloud'
       and i.status in ('connected', 'error') and i.verified_at is not null;
    if v_secret is null then
      v_code := 'connection';
    elsif not app.files_quota_ok(v_row.organization_id, 1) then
      v_code := 'quota';
    end if;
  end if;
  if v_code is not null then
    perform app.whatsapp_media_end(v_row.id, v_code);
    return jsonb_build_object('refused', v_code);
  end if;
  -- a new path for this lease; an earlier lease's path (an upload that may have happened) goes to the orphan cleanup
  if v_row.upload_path is not null then
    perform app.quote_pdf_abandon(v_row.organization_id, v_row.upload_path);
  end if;
  v_path := v_row.organization_id::text || '/' || gen_random_uuid()::text;
  update app.whatsapp_media m set lease_id = p_lease, upload_path = v_path where m.id = v_row.id;
  return jsonb_build_object(
    'media_id', v_row.media_id,
    'mime', v_row.declared_mime,
    'phone_number_id', v_number,
    'integration_id', v_row.integration_id,
    'secret', v_secret,
    'path', v_path,
    'max_bytes', app.whatsapp_media_max_bytes());
end;
$$;
revoke all on function public.whatsapp_media_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.whatsapp_media_claim(uuid, uuid) to service_role;

create or replace function public.whatsapp_media_record(p_job uuid, p_lease uuid, p_outcome text, p_size bigint default null,
                                                       p_mime text default null, p_code text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_row app.whatsapp_media;
  v_wm public.whatsapp_messages;
  v_obj record;
  v_mime text;
  v_code text;
  v_id uuid;
  v_zone text;
  v_last boolean;
begin
  v_job := app.whatsapp_media_job(p_job, p_lease);
  if v_job.id is null then
    return jsonb_build_object('refused', 'stale');
  end if;
  select * into v_row from app.whatsapp_media m
   where m.id = (v_job.payload ->> 'media_row_id')::uuid and m.organization_id = v_job.organization_id
   for update;
  if v_row.id is null or v_row.state <> 'pending' then
    return jsonb_build_object('status', 'finished');
  end if;
  if v_row.lease_id is distinct from p_lease or v_row.upload_path is null then
    return jsonb_build_object('refused', 'stale');
  end if;
  v_last := v_job.attempts >= app.job_max_attempts();

  if p_outcome = 'not_stored' then
    v_code := case when p_code in ('type', 'size', 'gone', 'provider') then p_code else 'provider' end;
    perform app.whatsapp_media_end(v_row.id, v_code);
    return jsonb_build_object('status', 'not_stored', 'code', v_code);
  elsif p_outcome = 'retry' then
    if v_last then
      perform app.whatsapp_media_end(v_row.id, 'provider');
      return jsonb_build_object('status', 'not_stored', 'code', 'provider');
    end if;
    return jsonb_build_object('status', 'retry');
  elsif p_outcome is distinct from 'uploaded' then
    return jsonb_build_object('refused', 'invalid');
  end if;

  -- uploaded: the object at the answered path, exactly as stated
  v_mime := app.whatsapp_media_mime(p_mime);
  select * into v_obj from app.record_file_object(v_row.upload_path);
  if not coalesce(v_obj.present, false) then
    if v_last then
      perform app.whatsapp_media_end(v_row.id, 'provider');
      return jsonb_build_object('status', 'not_stored', 'code', 'provider');
    end if;
    return jsonb_build_object('status', 'retry');
  end if;
  if v_mime is null or not (v_mime = any (app.file_allowed_types())) or v_obj.mimetype is distinct from v_mime then
    v_code := 'type';
  elsif p_size is null or p_size < 1 or p_size > app.whatsapp_media_max_bytes() or v_obj.size is distinct from p_size then
    v_code := 'size';
  end if;
  if v_code is null then
    select * into v_wm from public.whatsapp_messages w
     where w.organization_id = v_row.organization_id and w.id = v_row.whatsapp_message_id
     for update;
    v_code := app.whatsapp_media_refusal(v_row, v_wm);
  end if;
  if v_code is null then
    -- the quota, under files_before_insert's own lock
    perform pg_advisory_xact_lock(hashtextextended('files_quota:' || v_row.organization_id::text, 0));
    if not app.files_quota_ok(v_row.organization_id, p_size) then
      v_code := 'quota';
    end if;
  end if;
  if v_code is not null then
    perform app.whatsapp_media_end(v_row.id, v_code);
    return jsonb_build_object('status', 'not_stored', 'code', v_code);
  end if;

  -- a record file of the record the message belongs to now; the row's path is <org>/<id> (files_before_insert), so the
  -- id is the path's; no uploader (the server), confirmed
  v_id := substr(v_row.upload_path, length(v_row.organization_id::text) + 2)::uuid;
  v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = v_row.organization_id));
  insert into public.files (id, organization_id, lead_id, contact_id, name, mime_type, size_bytes)
  values (v_id, v_row.organization_id, v_wm.lead_id, v_wm.contact_id,
          app.whatsapp_media_file_name(v_row.message_type, v_row.declared_name, v_mime, v_wm.occurred_at, v_zone),
          v_mime, p_size);
  update public.files f set upload_checked_at = now() where f.organization_id = v_row.organization_id and f.id = v_id;
  update app.whatsapp_media m set state = 'stored', code = null, done_at = now() where m.id = v_row.id;
  update public.whatsapp_messages w set media_state = 'stored', media_code = null, media_file_id = v_id
   where w.organization_id = v_row.organization_id and w.id = v_row.whatsapp_message_id;
  return jsonb_build_object('status', 'stored');
end;
$$;
revoke all on function public.whatsapp_media_record(uuid, uuid, text, bigint, text, text) from public, anon, authenticated;
grant execute on function public.whatsapp_media_record(uuid, uuid, text, bigint, text, text) to service_role;

-- ----------------------------------------------------------------------------
-- The sweep: a row still pending whose job ended or died, or older than 2 days, ends not stored
-- ----------------------------------------------------------------------------
create or replace function app.sweep_whatsapp_media() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_n integer := 0;
begin
  for v_id in
    select m.id from app.whatsapp_media m
      left join app.jobs j on j.id = m.job_id
     where m.state = 'pending'
       and (j.id is null or j.status in ('done', 'dead', 'refused') or m.created_at < now() - interval '2 days')
     order by m.created_at
     limit 500
     for update of m skip locked
  loop
    perform app.whatsapp_media_end(v_id, 'expired');
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.sweep_whatsapp_media() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-whatsapp-media-sweep', '23 0,1,3-23 * * *', 'select app.sweep_whatsapp_media();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The webhook's one function: 021498's body; the text row's id is kept and app.whatsapp_inbound_extras called after it
-- ----------------------------------------------------------------------------
create or replace function public.whatsapp_inbound(p_phone_number_id text, p_messages jsonb, p_statuses jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_messages jsonb := case when jsonb_typeof(p_messages) = 'array' then p_messages else '[]'::jsonb end;
  v_statuses jsonb := case when jsonb_typeof(p_statuses) = 'array' then p_statuses else '[]'::jsonb end;
  v_n integer;
  v_org uuid;
  v_integration uuid;
  v_leads_on boolean;
  v_item jsonb;
  v_id text;
  v_from text;
  v_e164 text;
  v_type text;
  v_body text;
  v_name text;
  v_at timestamptz;
  v_ref jsonb;
  v_utm jsonb;
  v_attr jsonb;
  v_headline text;
  v_contact uuid;
  v_lead uuid;
  v_previous uuid;
  v_previous_contact uuid;
  v_running text;
  v_message uuid;
  -- WA-05: the text row's id, for the media and location step
  v_wm uuid;
  v_token text;
  v_result jsonb;
  v_state text;
  v_hint text;
  v_received integer := 0;
  v_duplicates integer := 0;
  v_ignored integer := 0;
  v_retry integer := 0;
  v_failed integer := 0;
  v_refused integer := 0;
  v_settled integer := 0;
begin
  if p_phone_number_id is null or p_phone_number_id !~ '^[0-9]{1,40}$' then
    return jsonb_build_object('refused', 'number');
  end if;
  v_n := jsonb_array_length(v_messages) + jsonb_array_length(v_statuses);
  if v_n > 500 then
    return jsonb_build_object('refused', 'items');
  end if;
  if v_n = 0 then
    return jsonb_build_object('status', 'ok', 'received', 0);
  end if;
  -- the limits are taken before this call by public.whatsapp_inbound_rate_take, in its own short transaction (H1)

  -- only a live AND verified connection takes a number's messages (fail closed, question 752)
  select i.organization_id, i.id into v_org, v_integration from public.integrations i
   where i.provider = 'whatsapp_cloud' and i.external_id = p_phone_number_id and i.status in ('connected', 'error')
     and i.verified_at is not null;
  if v_org is null then
    if exists (select 1 from public.integrations i
                where i.provider = 'whatsapp_cloud' and i.external_id = p_phone_number_id and i.status in ('connected', 'error')) then
      return jsonb_build_object('status', 'not_taken');
    end if;
    return jsonb_build_object('status', 'unknown_number');
  end if;
  -- (750) א the plan key; a cancelled or deleted business (or one waiting for deletion) takes nothing
  if not app.org_has_feature(v_org, 'whatsapp_inbox') or not app.org_takes_leads(v_org) then
    perform app.whatsapp_drop_note(v_org, jsonb_array_length(v_messages), 0, 0, 0);
    return jsonb_build_object('status', 'not_taken');
  end if;
  v_leads_on := app.org_leads_enabled(v_org);

  -- statuses of messages the business sent: forward only (sent -> delivered -> read; failed only from sent)
  with items as (
    select distinct on (x ->> 'id') x ->> 'id' as id, x ->> 'status' as status,
           case when (x ->> 'code') ~ '^[A-Za-z0-9_.:-]{1,64}$' then x ->> 'code' end as code
      from jsonb_array_elements(v_statuses) x
     where jsonb_typeof(x) = 'object' and (x ->> 'id') ~ '^[!-~]{1,200}$'
       and (x ->> 'status') in ('sent', 'delivered', 'read', 'failed')
     order by x ->> 'id', case x ->> 'status' when 'read' then 0 when 'delivered' then 1 when 'sent' then 2 else 3 end
  ),
  done as (
    update public.messages m
       set status = i.status,
           delivered_at = case when i.status in ('delivered', 'read') then coalesce(m.delivered_at, now()) else m.delivered_at end,
           provider_error_code = case when i.status = 'failed' then coalesce(i.code, 'undelivered') else m.provider_error_code end,
           updated_at = now()
      from items i
     where m.organization_id = v_org and m.provider = 'whatsapp_cloud' and m.channel = 'whatsapp'
       and m.direction = 'outbound' and m.provider_message_id = i.id
       and ((i.status = 'failed' and m.status = 'sent')
            or (i.status <> 'failed' and m.status in ('sent', 'delivered', 'read')
                and (case i.status when 'read' then 3 when 'delivered' then 2 else 1 end)
                    > (case m.status when 'read' then 3 when 'delivered' then 2 else 1 end)))
    returning 1
  )
  select count(*) into v_settled from done;

  for v_item in select x from jsonb_array_elements(v_messages) x loop
    begin
      v_contact := null;
      v_lead := null;
      v_previous := null;
      v_previous_contact := null;
      if jsonb_typeof(v_item) <> 'object' then
        v_failed := v_failed + 1;
        continue;
      end if;
      v_id := btrim(coalesce(v_item ->> 'id', ''));
      v_from := btrim(coalesce(v_item ->> 'from', ''));
      if v_id !~ '^[!-~]{1,200}$' or v_from !~ '^[1-9][0-9]{7,14}$' then
        v_failed := v_failed + 1;
        continue;
      end if;
      v_e164 := '+' || v_from;
      v_type := case when v_item ->> 'type' in ('text', 'image', 'audio', 'video', 'document', 'sticker', 'location',
                                                'contacts', 'interactive', 'button', 'reaction', 'order', 'system',
                                                'unsupported')
                     then v_item ->> 'type' else 'other' end;
      v_body := app.whatsapp_body(v_item -> 'body');
      v_name := app.whatsapp_text(v_item -> 'name', 200);
      v_at := case when (v_item ->> 'timestamp') ~ '^[0-9]{1,12}$'
                   then least(now(), greatest(now() - interval '7 days', to_timestamp((v_item ->> 'timestamp')::bigint)))
                   else now() end;
      v_ref := case when jsonb_typeof(v_item -> 'referral') = 'object' then v_item -> 'referral' end;

      -- one sender at a time per business: two posts never make two leads for one new number
      perform pg_advisory_xact_lock(hashtextextended('whatsapp_sender:' || v_org::text || ':' || v_e164, 0));
      if exists (select 1 from public.messages m
                  where m.organization_id = v_org and m.provider = 'whatsapp_cloud' and m.provider_message_id = v_id) then
        v_duplicates := v_duplicates + 1;
        continue;
      end if;

      -- WAB-04: the ad the conversation started from
      v_headline := app.whatsapp_text(v_ref -> 'headline', 200);
      v_utm := case when v_ref is not null then jsonb_strip_nulls(jsonb_build_object(
                 'utm_source', 'whatsapp', 'utm_medium', 'ctwa',
                 'utm_campaign', v_headline,
                 'utm_content', app.whatsapp_text(v_ref -> 'source_id', 200))) end;

      -- (749) ב an open lead first (leads module on), then a contact (its primary phone or a further one)
      if v_leads_on then
        select l.id into v_lead from public.leads l
          join public.lead_statuses s on s.organization_id = l.organization_id and s.id = l.status_id
         where l.organization_id = v_org and l.deleted_at is null and l.converted_at is null
           and s.kind = 'open' and l.phone_e164 = v_e164
         order by l.created_at desc, l.id
         limit 1;
      end if;
      if v_lead is null then
        select c.id into v_contact from public.contacts c
         where c.organization_id = v_org and c.deleted_at is null
           and (c.phone_e164 = v_e164
                or c.id in (select ch.contact_id from public.contact_channels ch
                             where ch.organization_id = v_org and ch.value_e164 = v_e164))
         order by c.created_at desc, c.id
         limit 1;
      end if;
      -- (753) ב a lead with the number that is not open (a closed status, or converted): the most recent one. Converted
      -- into a live contact: the message goes to that contact (as intake's repeat inquiry would). Otherwise it stays
      -- closed and untouched, and the message makes a NEW lead below that points back to it.
      -- review L3: among the number's live leads, one converted into a LIVE contact comes first (its contact takes the
      -- message), before the newest lead is treated as closed
      if v_leads_on and v_lead is null and v_contact is null then
        select l.converted_contact_id into v_previous_contact from public.leads l
          join public.contacts c on c.organization_id = l.organization_id and c.id = l.converted_contact_id
         where l.organization_id = v_org and l.deleted_at is null and l.phone_e164 = v_e164 and c.deleted_at is null
         order by l.created_at desc, l.id
         limit 1;
        if v_previous_contact is not null then
          v_contact := v_previous_contact;
        else
          select l.id into v_previous from public.leads l
           where l.organization_id = v_org and l.deleted_at is null and l.phone_e164 = v_e164
           order by l.created_at desc, l.id
           limit 1;
        end if;
      end if;

      if v_contact is null and v_lead is null then
        -- a reaction or a system notice from an unknown number makes no lead
        if v_type in ('reaction', 'system') then
          v_ignored := v_ignored + 1;
          continue;
        end if;
        -- (748) א through the intake: distribution, notices, source and the leads-off path are intake_submit's own
        v_attr := case when v_ref is not null then jsonb_strip_nulls(v_utm || jsonb_build_object(
                    'ctwa_clid', app.whatsapp_text(v_ref -> 'ctwa_clid', 500),
                    'referrer_url', app.whatsapp_text(v_ref -> 'source_url', 2000))) end;
        v_token := app.whatsapp_intake_form(v_org);
        -- (753) ב: with a closed lead on the number, intake is given the sender WITHOUT the number, so its repeat-inquiry
        -- match (by phone) cannot attach the message to the closed lead; every other rule of intake holds (distribution,
        -- notices, source, limits). The number is written on the new lead right after (below). Intake needs a name, a
        -- phone or an email: a neutral 'WhatsApp' stands in for a missing name and stays the lead's name (RVW-197: the
        -- notice, the inquiry and the intake's events already carry it; review M-a: never the number, so the inquiry's
        -- history holds no stand-in phone).
        v_result := public.intake_submit(v_token, 'whatsapp',
                      jsonb_strip_nulls(jsonb_build_object(
                        'full_name', case when v_previous is null then v_name else coalesce(v_name, 'WhatsApp') end,
                        'phone', case when v_previous is null then v_e164 end,
                        'message', v_body, 'attribution', v_attr)),
                      null, 'whatsapp-cloud', false);
        if v_result ->> 'contact_id' ~ '^[0-9a-f-]{36}$' then
          v_contact := (v_result ->> 'contact_id')::uuid;
        elsif v_result ->> 'lead_id' ~ '^[0-9a-f-]{36}$' then
          v_lead := (v_result ->> 'lead_id')::uuid;
        end if;
        -- review M-b: every "store nothing" answer below raises, so this entry's subtransaction rolls back what intake
        -- wrote; the handler counts it
        if v_contact is null and v_lead is null then
          raise exception 'whatsapp entry not stored' using errcode = 'P0001', hint = 'whatsapp:failed';
        end if;
        -- review M2 (a): intake may answer a record in the bin; nothing is stored on it
        if (v_contact is not null and exists (select 1 from public.contacts c where c.organization_id = v_org
                                                 and c.id = v_contact and c.deleted_at is not null))
           or (v_contact is null and exists (select 1 from public.leads l where l.organization_id = v_org
                                                and l.id = v_lead and l.deleted_at is not null)) then
          raise exception 'whatsapp entry refused' using errcode = 'P0001', hint = 'whatsapp:refused';
        end if;
        if v_previous is not null then
          if v_lead is null or v_contact is not null then
            -- not a new lead of this business (never expected with leads on): nothing is stored
            raise exception 'whatsapp entry not stored' using errcode = 'P0001', hint = 'whatsapp:failed';
          end if;
          -- review M-a: the number is the intake's own data, not a change: the write is marked as an
          -- automation's for its one statement (as transfer_records does), so it starts no automation, then the
          -- previous value comes back
          v_running := current_setting('app.automation_running', true);
          perform set_config('app.automation_running', 'on', true);
          -- RVW-197: only the number; the name stays the one intake made (the sender's, else 'WhatsApp')
          update public.leads l set phone = v_e164
           where l.organization_id = v_org and l.id = v_lead;
          perform set_config('app.automation_running', coalesce(v_running, ''), true);
          -- one server entry with no author on the new lead: the closed lead it follows (its id only, never its name, so
          -- an erasure of the old lead leaves nothing of it here); neither contact nor activity
          insert into public.activities (organization_id, type, lead_id, body, metadata, created_by)
          values (v_org, 'system', v_lead, 'פנייה חדשה ממספר של ליד קודם שנסגר.',
                  jsonb_build_object('kind', 'whatsapp_previous_lead', 'previous_lead_id', v_previous), null);
        end if;
      elsif v_ref is not null then
        -- WAB-04 / SEG-02: a known record moves its last source only (the first source is filled only while empty, DQL-04)
        perform app.attribution_touch(case when v_contact is not null then 'contact' else 'lead' end, v_org,
                                      coalesce(v_contact, v_lead), app.whatsapp_lead_source(v_org), v_headline, v_utm);
      end if;

      insert into public.messages (organization_id, lead_id, contact_id, channel, direction, status, provider,
                                   provider_message_id, occurred_at)
      values (v_org, v_lead, v_contact, 'whatsapp', 'inbound', 'received', 'whatsapp_cloud', v_id, v_at)
      returning id into v_message;
      -- owner (770) ב: the number (connection) the customer wrote to, and the number they wrote from, so a reply goes from
      -- the one to the other
      insert into public.whatsapp_messages (organization_id, message_id, lead_id, contact_id, direction, message_type, body, occurred_at,
                                            integration_id, from_e164)
      values (v_org, v_message, v_lead, v_contact, 'inbound', v_type, v_body, v_at, v_integration, v_e164)
      returning id into v_wm;
      -- WA-05 (owner (769) א): a media item waits for the worker's download, a location keeps its point; never fails the entry
      perform app.whatsapp_inbound_extras(v_org, v_integration, v_wm, v_type, v_item);
      v_received := v_received + 1;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
      if v_hint = 'rate_limited' or v_state in ('40P01', '40001', '55P03', '23505') then
        -- Meta sends the post again; what was stored is not stored twice
        v_retry := v_retry + 1;
      elsif v_hint = 'whatsapp:refused' then
        v_refused := v_refused + 1;
      elsif v_hint = 'whatsapp:failed' then
        v_failed := v_failed + 1;
      else
        v_failed := v_failed + 1;
        raise warning 'whatsapp message not stored (%): %', v_org, v_state;
      end if;
    end;
  end loop;

  -- review L2: what the business never got, counted for the day (a short row lock taken last, right before commit)
  perform app.whatsapp_drop_note(v_org, 0, v_ignored, v_refused, v_failed);
  return jsonb_build_object('status', 'ok', 'received', v_received, 'duplicates', v_duplicates, 'ignored', v_ignored,
                            'retry', v_retry, 'failed', v_failed, 'refused', v_refused, 'statuses', v_settled);
end;
$$;
revoke all on function public.whatsapp_inbound(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.whatsapp_inbound(text, jsonb, jsonb) to service_role;
-- lead intake's exception to the server role's 8 seconds (owner (660) א; a post can make up to 500 records through intake)
alter function public.whatsapp_inbound(text, jsonb, jsonb) set statement_timeout = '60s';
