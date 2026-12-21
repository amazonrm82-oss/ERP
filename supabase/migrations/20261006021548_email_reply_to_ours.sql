-- =============================================================================
-- EML-04 / owner (783) א: the Reply-To of the system's emails is ours, and a reply is forwarded to the person
-- =============================================================================
-- Owner, 16 December 2026, answer (783) א: "כתובת התשובה באימייל מהמערכת היא רק שלנו, והמערכת מעבירה את התשובה גם לתיבה של
-- הנציג (מחליף את 8 ב לגבי כתובת התשובה). מאושר שימוש חדש במפתח השירות לקליטת תשובות אימייל, בתנאי כלל 5: webhook חתום של
-- ספק האימייל, התשובה נרשמת רק על הרשומה שההודעה המקורית יצאה ממנה, תשובה שלא משויכת נזרקת ונספרת בלבד, בדיקות מסד, סקירה
-- עצמאית ושורת In use."
--
-- 1. Reply-To. public.email_job_compose (the OPS-04 worker's email composer, service_role, the live lease) now mints, after
--    app.email_compose_core answered an email (never on a refusal), one reply token for this job and lease
--    (app.email_reply_token_mint) and answers `reply_local_part` ('reply+<32 hex>') beside the old `reply_to`. The worker puts
--    `reply+<hex>@<INBOUND_EMAIL_DOMAIN>` in Reply-To and NO personal address while the inbound webhook is configured
--    (INBOUND_EMAIL_PROVIDER and INBOUND_EMAIL_DOMAIN, src/features/inbound-email/reply-address.ts); while it is not, the
--    worker keeps today's Reply-To (owner (8) ב: the person), so a reply never goes nowhere. app.email_compose_core is
--    UNCHANGED (test 367's pin of it holds).
--    One token per lease: only its SHA-256 is kept, so a retry cannot send the same token again; every token of a job stays
--    valid (the unique key on job_id is taken off), so a reply to the email of any try reaches the record. At most one per
--    lease (unique (job_id, lease_id)); a job has at most app.job_max_attempts() leases.
--    The token row keeps, server-only, the person the email answered to (forward_user_id: the job's reply_to_user_id (a card
--    send), else the ONE active member whose sign-in address the composer answered as reply_to (an automation's or a quote's
--    owner), else null) and the job's deal (deal_id), both composite FKs set null of the column. A token once minted for a
--    lease is never replaced (a second mint for the same lease answers null).
-- 2. Forwarding. public.email_inbound (021515's body plus one call) hands a reply it stored through a reply token to
--    app.email_reply_forward_queue, which picks the person: the token's person while an active member who reads the record the
--    reply was stored on (app.user_can_read_record or an HEB-08 deputy's reading), else the job's live deal's owner, else the
--    record's owner, while an active NON-VIEWER member who reads the record; nobody = counted only
--    (app.email_reply_forward_days.no_target). It queues ONE OPS-04 job `email.forward` (payload exactly {message_id, user_id},
--    ids only) per stored reply (app.email_reply_forwards), only while a worker asked for the kind in the last day (else counted,
--    `unavailable`). Its own exception block: a failure warns and counts (`failed`), never loses the stored reply; 40P01, 40001
--    and 55P03 are raised again so the provider retries.
--    The worker claims `email.forward` in its staff pass (with digest.send) while the email channel has a provider, and calls
--    with the service key only public.email_forward_compose (service_role, the live lease): it re-checks the job, the open
--    (writable) business, the stored inbound reply, the record still live, the person still an active member who reads it and
--    a plain sign-in address, and answers {to, business_name, record_kind, record_id, record_name, subject, text,
--    sender_verified} or {refused: code} (final, nothing sent). A staff message: no customer quota, rate or consent applies.
--    The app writes the fixed Hebrew header (`forward-draft-1`, src/features/inbound-email/forward-email.ts) and the stored text,
--    plain, no attachments, no reply-to; addresses and text are never logged.
-- Unattached replies (an unknown or expired token, a record gone) are dropped and counted as before (021515).
-- New service-key function: public.email_forward_compose. md5 pins in tests 367 (email_job_compose), 497 (the new functions,
-- email_inbound, email_reply_token_issue), 381/387/397 (app.job_kinds, app.job_payload_ok).
-- Review of the lane (21 December 2026): the reader rule also applies the PRM-03 custom role's view scope
-- (app.user_role_scope_covers); at most 10 forwards per sent email and 50 per person, each per business day (over = counted
-- `capped`); the person comes from the job's reply_to_user_id, the address match only as the fallback and only when exactly
-- one active member holds the address; a minted token is never overwritten; the person is the one of the token the customer
-- actually answered.
-- New FK constraints are added NOT VALID here and validated in 021549. No destructive statements, no row removal, no escaped
-- code points; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The reply tokens: one per lease, with the person and the deal
-- ----------------------------------------------------------------------------
alter table app.email_reply_tokens add column if not exists lease_id uuid;
alter table app.email_reply_tokens add column if not exists forward_user_id uuid;
alter table app.email_reply_tokens add column if not exists deal_id uuid;
alter table app.email_reply_tokens drop constraint if exists email_reply_tokens_job_id_key;
create index if not exists email_reply_tokens_job_idx on app.email_reply_tokens (job_id, created_at);
create unique index if not exists email_reply_tokens_job_lease_one on app.email_reply_tokens (job_id, lease_id) where lease_id is not null;
create index if not exists email_reply_tokens_forward_user_idx on app.email_reply_tokens (organization_id, forward_user_id);
create index if not exists email_reply_tokens_deal_idx on app.email_reply_tokens (organization_id, deal_id);
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'email_reply_tokens_forward_user_fk'
                   and conrelid = 'app.email_reply_tokens'::regclass) then
    alter table app.email_reply_tokens add constraint email_reply_tokens_forward_user_fk
      foreign key (organization_id, forward_user_id) references public.memberships (organization_id, user_id)
      on delete set null (forward_user_id) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'email_reply_tokens_deal_fk'
                   and conrelid = 'app.email_reply_tokens'::regclass) then
    alter table app.email_reply_tokens add constraint email_reply_tokens_deal_fk
      foreign key (organization_id, deal_id) references public.deals (organization_id, id)
      on delete set null (deal_id) not valid;
  end if;
end;
$$;

-- one forward per stored reply (ids only; cascades with the message)
create table if not exists app.email_reply_forwards (
  message_id      uuid primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id         uuid not null,
  job_id          uuid,
  -- the sent email's job the reply answered (no FK: a count only)
  source_job_id   uuid,
  composed_at     timestamptz,
  created_at      timestamptz not null default now(),
  constraint email_reply_forwards_message_fk foreign key (organization_id, message_id)
    references public.messages (organization_id, id) on delete cascade
);
create index if not exists email_reply_forwards_org_message_idx on app.email_reply_forwards (organization_id, message_id);
create index if not exists email_reply_forwards_source_idx on app.email_reply_forwards (organization_id, source_job_id, created_at);
create index if not exists email_reply_forwards_user_idx on app.email_reply_forwards (organization_id, user_id, created_at);
alter table app.email_reply_forwards enable row level security;
revoke all on app.email_reply_forwards from public, anon, authenticated, service_role;

-- replies that were stored but not forwarded, per business and UTC day (counts only)
create table if not exists app.email_reply_forward_days (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  day             date not null,
  no_target       integer not null default 0,
  unavailable     integer not null default 0,
  failed          integer not null default 0,
  capped          integer not null default 0,
  primary key (organization_id, day)
);
alter table app.email_reply_forward_days enable row level security;
revoke all on app.email_reply_forward_days from public, anon, authenticated, service_role;

create or replace function app.email_reply_forward_note(p_org uuid, p_kind text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if p_org is null or p_kind not in ('no_target', 'unavailable', 'failed', 'capped') then
    return;
  end if;
  insert into app.email_reply_forward_days as d (organization_id, day, no_target, unavailable, failed, capped)
  values (p_org, (now() at time zone 'UTC')::date, (p_kind = 'no_target')::int, (p_kind = 'unavailable')::int,
          (p_kind = 'failed')::int, (p_kind = 'capped')::int)
  on conflict (organization_id, day) do update
    set no_target = d.no_target + excluded.no_target, unavailable = d.unavailable + excluded.unavailable,
        failed = d.failed + excluded.failed, capped = d.capped + excluded.capped;
end;
$$;
revoke all on function app.email_reply_forward_note(uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Minting a token for one email job's live lease (definer, no grants)
-- ----------------------------------------------------------------------------
-- Answers 'reply+<32 hex>' or null (not a running email message.send job on that live lease, or a token was already minted
-- for this lease: it is never replaced, so the address already put in Reply-To keeps working). Only the SHA-256 is kept.
create or replace function app.email_reply_token_mint(p_job uuid, p_lease uuid, p_forward_user uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job record;
  v_token text;
  v_user uuid;
  v_deal uuid;
  v_done boolean;
begin
  select j.id, j.organization_id, j.kind, j.status, j.lease_id, j.locked_until, j.payload into v_job
    from app.jobs j where j.id = p_job;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now()
     or v_job.organization_id is null or coalesce(v_job.payload ->> 'channel', '') <> 'email' then
    return null;
  end if;
  -- the person only while a member of the job's own business (the FK's shape), the deal only while a deal of it
  select m.user_id into v_user from public.memberships m
   where m.organization_id = v_job.organization_id and m.user_id = p_forward_user;
  if (v_job.payload ->> 'deal_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select d.id into v_deal from public.deals d
     where d.organization_id = v_job.organization_id and d.id = (v_job.payload ->> 'deal_id')::uuid;
  end if;
  v_token := encode(extensions.gen_random_bytes(16), 'hex');
  insert into app.email_reply_tokens (token_sha256, organization_id, job_id, lease_id, forward_user_id, deal_id)
  values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_job.organization_id, v_job.id, p_lease, v_user, v_deal)
  on conflict do nothing
  returning true into v_done;
  if not coalesce(v_done, false) then
    return null;
  end if;
  return 'reply+' || v_token;
end;
$$;
revoke all on function app.email_reply_token_mint(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- 021515's public helper keeps its signature and its answer; it mints through the same rule (no person kept); a lease that
-- already has its token answers {refused: 'lease'} and never replaces it
create or replace function public.email_reply_token_issue(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_local text;
begin
  v_local := app.email_reply_token_mint(p_job, p_lease, null);
  if v_local is null then
    return jsonb_build_object('refused', 'lease');
  end if;
  return jsonb_build_object('local_part', v_local);
end;
$$;
revoke all on function public.email_reply_token_issue(uuid, uuid) from public, anon, authenticated;
grant execute on function public.email_reply_token_issue(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- The composer's wrapper: 021275's body plus the token after an email (app.email_compose_core unchanged)
-- ----------------------------------------------------------------------------
create or replace function public.email_job_compose(p_job uuid, p_lease uuid, p_site_url text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_answer jsonb;
  v_org uuid;
  v_user uuid;
  v_local text;
begin
  v_answer := app.email_compose_core(p_job, p_lease, p_site_url);
  if v_answer ? 'refused' and (v_answer ->> 'refused') is distinct from 'stale' then
    perform app.email_usage_give_back(p_job);
  end if;
  if not (v_answer ? 'refused') and v_answer ? 'to' then
    -- owner (783) א: the person the email answered to, kept with the token so a reply can be forwarded to them: the card's
    -- sender (reply_to_user_id), else the ONE active member whose sign-in address the composer answered as reply_to (an
    -- automation's or a quote's owner, owner (8) ב's rule); two members on one address = nobody (the queue's fallback decides)
    select j.organization_id, case when (j.payload ->> 'reply_to_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                   then (j.payload ->> 'reply_to_user_id')::uuid end
      into v_org, v_user
      from app.jobs j where j.id = p_job;
    if v_user is null and jsonb_typeof(v_answer -> 'reply_to') = 'string' then
      select case when count(*) = 1 then min(m.user_id::text)::uuid end into v_user
        from public.memberships m join auth.users u on u.id = m.user_id
       where m.organization_id = v_org and m.status = 'active'
         and lower(btrim(coalesce(u.email, ''))) = lower(btrim(v_answer ->> 'reply_to'));
    end if;
    v_local := app.email_reply_token_mint(p_job, p_lease, v_user);
    if v_local is not null then
      v_answer := v_answer || jsonb_build_object('reply_local_part', v_local);
    end if;
  end if;
  return v_answer;
end;
$$;
revoke all on function public.email_job_compose(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.email_job_compose(uuid, uuid, text) to service_role;
-- 021461 (owner (660) א): the composer keeps its 60 seconds
alter function public.email_job_compose(uuid, uuid, text) set statement_timeout = '60s';

-- ----------------------------------------------------------------------------
-- The job kind
-- ----------------------------------------------------------------------------
create or replace function app.job_kinds() returns text[]
language sql immutable
set search_path = ''
as $$ select array['message.send', 'import.run', 'export.run', 'digest.send', 'report.send', 'invite.send', 'invoice.issue',
                   'payment_link.create', 'payment_link.refund', 'signup.send', 'billing.charge',
                   'documents.pull', 'documents.import', 'waitlist.send', 'billing.notice',
                   'computed.refresh', 'computed.number', 'webhook.deliver', 'ai.step', 'whatsapp.media',
                   'ads.event', 'ads.spend', 'recurring.charge', 'email.forward']::text[] $$;
revoke all on function app.job_kinds() from public, anon, authenticated;

insert into app.job_kind_seen (kind) select k from unnest(app.job_kinds()) k on conflict (kind) do nothing;

-- the payload: 021531's body plus one branch, exactly {message_id, user_id} for email.forward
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
    -- owner (783) א: a customer's stored reply (its public.messages id) and the person it is forwarded to, nothing else
    when p_kind = 'email.forward' then
      coalesce(
        coalesce((select bool_and(k in ('message_id', 'user_id')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 2
        and jsonb_typeof(p_payload -> 'message_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and (p_payload ->> 'message_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    else false
  end
$function$;
revoke all on function app.job_payload_ok(text, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Forwarding a stored reply to the person
-- ----------------------------------------------------------------------------
-- does this person read the live lead or contact (the record's select rule for a named person: app.user_can_read_record, or
-- an HEB-08 deputy's reading), as an active member of the business; p_non_viewer also refuses a viewer
create or replace function app.email_forward_reads(p_org uuid, p_user uuid, p_lead uuid, p_contact uuid, p_non_viewer boolean)
returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_creator uuid;
  v_found boolean := false;
  v_kind text := case when p_contact is not null then 'contact' else 'lead' end;
begin
  if p_org is null or p_user is null or num_nonnulls(p_lead, p_contact) <> 1 then
    return false;
  end if;
  if not exists (select 1 from public.memberships m
                  where m.organization_id = p_org and m.user_id = p_user and m.status = 'active'
                    and (not p_non_viewer or m.role <> 'viewer')) then
    return false;
  end if;
  if p_contact is not null then
    select true, c.owner_id, c.team_id, c.created_by into v_found, v_owner, v_team, v_creator from public.contacts c
     where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null;
  else
    select true, l.owner_id, l.team_id, l.created_by into v_found, v_owner, v_team, v_creator from public.leads l
     where l.organization_id = p_org and l.id = p_lead and l.deleted_at is null;
  end if;
  if not coalesce(v_found, false) then
    return false;
  end if;
  -- review (HIGH): a PRM-03 custom role narrows what the person reads (the restrictive *_role_limit policies' rule)
  if not coalesce(app.user_role_scope_covers(p_org, p_user, v_kind, 'view', v_owner, v_team, v_creator), false) then
    return false;
  end if;
  return coalesce(app.user_can_read_record(p_org, p_user, v_owner, v_team), false)
      or coalesce(app.user_deputy_reads(p_org, p_user, v_kind, coalesce(p_contact, p_lead)), false);
end;
$$;
revoke all on function app.email_forward_reads(uuid, uuid, uuid, uuid, boolean) from public, anon, authenticated, service_role;

-- the caps (review, MEDIUM): forwards of one sent email, and forwards to one person, per business day
create or replace function app.email_reply_forward_limits(out per_email integer, out per_person integer)
language sql immutable
set search_path = ''
as $$ select 10, 50 $$;
revoke all on function app.email_reply_forward_limits() from public, anon, authenticated, service_role;

-- Called by public.email_inbound right after it stored a reply that came through a reply token (p_message: the new inbound
-- public.messages row; p_job: the sent email's job; p_token_sha256: the token the customer answered). Picks the person and
-- queues one email.forward job; never raises but for 40P01, 40001 and 55P03 (the provider then retries the whole email).
-- Answers queued | no_target | unavailable | capped | exists | failed.
create or replace function app.email_reply_forward_queue(p_org uuid, p_message uuid, p_job uuid, p_token_sha256 text) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_lead uuid;
  v_contact uuid;
  v_token record;
  v_user uuid;
  v_owner uuid;
  v_job uuid;
  v_since timestamptz;
  v_limits record;
  v_state text;
begin
  begin
    if exists (select 1 from app.email_reply_forwards f where f.message_id = p_message) then
      return 'exists';
    end if;
    select em.lead_id, em.contact_id into v_lead, v_contact from public.email_messages em
     where em.organization_id = p_org and em.message_id = p_message and em.direction = 'inbound';
    if v_lead is null and v_contact is null then
      perform app.email_reply_forward_note(p_org, 'no_target');
      return 'no_target';
    end if;
    -- the person of the very token the customer answered (review, LOW)
    select t.forward_user_id, t.deal_id into v_token from app.email_reply_tokens t
     where t.token_sha256 = p_token_sha256 and t.organization_id = p_org and t.job_id = p_job;
    if v_token.forward_user_id is not null
       and app.email_forward_reads(p_org, v_token.forward_user_id, v_lead, v_contact, false) then
      v_user := v_token.forward_user_id;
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
        v_user := v_owner;
      end if;
    end if;
    if v_user is null then
      perform app.email_reply_forward_note(p_org, 'no_target');
      return 'no_target';
    end if;
    if not exists (select 1 from app.job_kind_seen s
                    where s.kind = 'email.forward' and s.last_claimed_at > now() - interval '1 day') then
      perform app.email_reply_forward_note(p_org, 'unavailable');
      return 'unavailable';
    end if;
    -- the caps, judged under one lock per business and person (the business day in the business's zone)
    perform pg_advisory_xact_lock(hashtextextended('email_reply_forward:' || p_org::text || ':' || v_user::text, 0));
    v_since := (date_trunc('day', now() at time zone app.intake_zone((select o.timezone from public.organizations o where o.id = p_org)))
                at time zone app.intake_zone((select o.timezone from public.organizations o where o.id = p_org)));
    select * into v_limits from app.email_reply_forward_limits();
    if (select count(*) from app.email_reply_forwards f
         where f.organization_id = p_org and f.source_job_id = p_job and f.created_at >= v_since) >= v_limits.per_email
       or (select count(*) from app.email_reply_forwards f
            where f.organization_id = p_org and f.user_id = v_user and f.created_at >= v_since) >= v_limits.per_person then
      perform app.email_reply_forward_note(p_org, 'capped');
      return 'capped';
    end if;
    v_job := app.enqueue_job(p_org, 'email.forward', jsonb_build_object('message_id', p_message, 'user_id', v_user), null);
    insert into app.email_reply_forwards (message_id, organization_id, user_id, job_id, source_job_id)
    values (p_message, p_org, v_user, v_job, p_job);
    return 'queued';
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
revoke all on function app.email_reply_forward_queue(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;

-- The worker's composer for email.forward (service_role, the live lease only). Answers {to, business_name, record_kind,
-- record_id, record_name, subject, text, sender_verified} or {refused: stale | invalid | business_closed | gone |
-- record_gone | person_gone | no_address}; every refusal but stale is final (nothing sent).
create or replace function public.email_forward_compose(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_org public.organizations;
  v_user uuid;
  v_message uuid;
  v_em public.email_messages;
  v_name text;
  v_record_name text;
  v_to text;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'email.forward' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('email.forward', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  v_message := (v_job.payload ->> 'message_id')::uuid;
  v_user := (v_job.payload ->> 'user_id')::uuid;
  select * into v_org from public.organizations o where o.id = v_job.organization_id;
  if v_org.id is null or not app.org_writable(v_org.id) then
    return jsonb_build_object('refused', 'business_closed');
  end if;
  -- the forward this job was queued for, and the stored inbound reply (it moves with conversions and merges)
  if not exists (select 1 from app.email_reply_forwards f
                  where f.message_id = v_message and f.organization_id = v_org.id and f.job_id = v_job.id
                    and f.user_id = v_user) then
    return jsonb_build_object('refused', 'gone');
  end if;
  select * into v_em from public.email_messages em
   where em.organization_id = v_org.id and em.message_id = v_message and em.direction = 'inbound';
  if v_em.id is null then
    return jsonb_build_object('refused', 'gone');
  end if;
  if v_em.contact_id is not null then
    select c.full_name into v_record_name from public.contacts c
     where c.organization_id = v_org.id and c.id = v_em.contact_id and c.deleted_at is null;
    if not found then
      return jsonb_build_object('refused', 'record_gone');
    end if;
  else
    select l.full_name into v_record_name from public.leads l
     where l.organization_id = v_org.id and l.id = v_em.lead_id and l.deleted_at is null;
    if not found then
      return jsonb_build_object('refused', 'record_gone');
    end if;
  end if;
  if not app.email_forward_reads(v_org.id, v_user, v_em.lead_id, v_em.contact_id, false) then
    return jsonb_build_object('refused', 'person_gone');
  end if;
  select nullif(btrim(coalesce(u.email, '')), '') into v_to from auth.users u where u.id = v_user;
  if not coalesce(app.email_address_ok(v_to), false) then
    return jsonb_build_object('refused', 'no_address');
  end if;
  update app.email_reply_forwards f set composed_at = now() where f.message_id = v_message;
  -- the invitation's rule (USR-09): a business name holding a link, an address or a scheme goes as the neutral word
  v_name := case
              when v_org.name is null or btrim(v_org.name) = '' or position('@' in v_org.name) > 0 or position('://' in v_org.name) > 0
                   or coalesce(app.message_external_link(v_org.name, null, null), true) then 'העסק'
              else v_org.name
            end;
  return jsonb_build_object(
    'to', v_to,
    'business_name', v_name,
    'record_kind', case when v_em.contact_id is not null then 'contact' else 'lead' end,
    'record_id', coalesce(v_em.contact_id, v_em.lead_id),
    'record_name', left(btrim(regexp_replace(coalesce(v_record_name, ''), '[[:cntrl:]]+', ' ', 'g')), 120),
    'subject', v_em.subject,
    'text', coalesce(v_em.body, ''),
    'sender_verified', v_em.sender_verified);
end;
$$;
revoke all on function public.email_forward_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.email_forward_compose(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- public.email_inbound: 021515's body plus one call (a reply stored through a token is forwarded)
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

  -- the plan key and the business's state
  if not app.org_has_feature(v_route.organization_id, 'email_inbound')
     or (v_route.kind = 'intake' and not app.org_takes_leads(v_route.organization_id))
     or (v_route.kind <> 'intake' and not app.org_writable(v_route.organization_id)) then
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
                v_at, v_route.user_id);
        v_entries := v_entries + 1;
      end loop;
      if v_entries = 0 then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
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
      perform app.email_reply_forward_queue(v_route.organization_id, v_message, v_route.job_id,
                                            encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex'));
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
