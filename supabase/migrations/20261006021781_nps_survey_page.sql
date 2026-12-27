-- =============================================================================
-- RET-03 follow-up, owner's answers (923) א, (976) ב and (977) א (27 December 2026): the customer answers the NPS survey on a
-- page of ours reached by a secret link, with a score 0..10 and an optional comment kept apart from the score
-- =============================================================================
-- (923) א: a secret-link answer page under hard rule 5's approved pattern (one security definer function per need, granted to
-- service_role only, which checks the token and does only what the page needs; no table is reached directly).
-- (976) ב: score 0..10 AND an optional free-text comment of up to 500 characters, kept SEPARATELY from the score in
-- public.nps_response_comments (no audit trigger, so it never reaches audit_log; cascades with its response, and so with the
-- contact: a person's privacy erasure, which purges the record first (audit_erase_record, PRV-03's person erasure), takes it;
-- in the full export and the person export).
-- (977) א: the survey message is MARKETING, as review_request: a recorded consent grant, the caps, the sending hours, the
-- "פרסומת" envelope and the unsubscribe link (the composers' marketing path: not in app.service_message_types). A person never
-- creates or converts a template of the type: constraint message_templates_nps_survey_mark ties the type to the server-only mark
-- notice_kind 'nps_survey'. The merge field {קישור לסקר} is a field of that type only (app.message_type_fields) and is filled
-- only by its branch of the composers, with a link minted last.
--
-- What is built:
-- * The type nps_survey (app.message_types; not a service type), its closed field list (first name, business name and phone,
--   {קישור לסקר}), {קישור לסקר} in app.message_merge_fields, and app.message_notice_template_problem judging it like
--   review_request (its closed field list, no outside link, the service length cap). Two DRAFT templates (SMS and email,
--   wording version 'nps-draft-1', = DEFAULT_NPS_SURVEY_TEMPLATES) seeded once per business and channel when a survey is first
--   sent (app.nps_survey_template_seeds; a deleted one is not brought back; never past the 50 cap), and their English
--   counterparts as rows 31 and 32 of app.english_notice_texts (HEB-07 strict: an English customer gets only an English one,
--   seeded by app.seed_english_notice_templates at the send when needed).
-- * Staff send from the contact card: public.nps_survey_send(org, contact, channel default null) (invoker: the contact is read
--   under the caller's RLS) over app.nps_survey_enqueue (definer, granted to authenticated for that wrapper; it judges again the
--   person (app.can_write: an active non-viewer, not a support session), a writable business, the plan key nps_surveys and the
--   live contact, which the caller must read: app.document_caller_reads or a live view share, within the custom role's view
--   scope, app.my_record_scope_ok; review of 27 December 2026), and refuses `business_details` while app.marketing_details_missing
--   (the envelope's address and phone) and `unavailable` while no worker asked for the chosen channel in the last day
--   (app.message_channel_asked). At most 30 surveys a person an hour across businesses and one open request per contact (not answered, not past
--   its 30 days, its job not refused or dead), under advisory locks (person, then contact). The channel: the one asked, else the
--   contact's preferred one of email / SMS, then email, then SMS; each needs an address (a plain email; for SMS phone_e164 and
--   app.sms_channel_open), no opt-out and a recorded grant on that address (app.consent_suppressed / app.consent_granted, judged
--   again by the composer at send time), and an active sendable template of the type in the customer's language. Answers {ok,
--   request_id, channel} or {ok:false, reason}; nothing personal in the request row but ids and the channel.
-- * app.nps_requests (RLS on, no grants; cascades with the contact; a merge moves it to the kept contact): one row per survey
--   sent; only the SHA-256 of the token is kept; the link lives 30 days from when it is minted; one answer per link.
-- * The OPS-04 job is message.send with ids only {channel, message_type 'nps_survey', template_id, contact_id, nps_request_id,
--   event_at = the request's end} (app.job_payload_ok: nps_request_id with type nps_survey only and always, a contact, email or
--   SMS, no other subject or person). The composers' branch (021776's bodies plus one declaration-free branch and one link block)
--   asks app.nps_survey_refusal right before sending (the request row is this job's, not answered, not expired, the same contact,
--   the template still the system's marked one, the key held, the business's public pages open) and mints the link LAST through
--   app.nps_survey_link_issue (a new token per lease; the request keeps only its hash).
-- * The page /f/nps/<token> and its route POST /api/forms/nps/<token> call only public.nps_public() (the business's display name,
--   logo, colour, built-with, the customer's language, open|answered and, while open, the privacy notice's contact (LEGAL-2);
--   never an id or a customer's name) and public.nps_public_submit()
--   (one score per link, source 'survey', responded on the business's today by app.nps_today, the comment into its own table,
--   cleaned of app.signup_invisible_class line by line), both service_role
--   only. One not-found rule app.nps_link_usable (unknown token, past its end, public pages closed, no key, the contact in the bin
--   or gone). Limits after the token lookup, before anything else is read: 120 calls per link and 60 per sender (the keyed IP hash,
--   scope nps, re-scoped per link by app.nps_link_sender, one of 1,024 buckets in app.nps_link_view_counts, no hash kept) in 10
--   minutes, page and submit together. Owner (984) ג: an answer of 0..6 sends one `system` notice (the contact's name and the
--   score only, linking to the contact) to its owner while an active non-viewer who reads it within their custom role's view
--   scope (app.user_role_scope_covers), else to the active owners and
--   admins (app.nps_low_score_notice, in its own exception block); nothing for 7..10.
-- * public.nps_contact_summary (invoker; 021670's body, due by app.nps_today, plus the latest response's comment and source) and app.merge_nps_responses
--   (021667's body plus the requests' move) are redefined.
-- * message_templates_notice_kind_check, message_templates_message_type_check and the tie message_templates_nps_survey_mark are
--   added NOT VALID here and validated in the next file. app.message_types, app.message_merge_fields, app.message_type_fields,
--   app.job_payload_ok, app.job_reference_columns, both composers and app.english_notice_texts are redefined from 021776's
--   bodies; app.message_notice_template_problem from 021235's; app.sample_untouched (021716's) and app.import_record_worked
--   (021721's) also count a survey sent as work.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The template mark and type (validated in the next file)
-- ----------------------------------------------------------------------------
alter table public.message_templates
  drop constraint if exists message_templates_notice_kind_check,
  add constraint message_templates_notice_kind_check
    check (notice_kind is null or notice_kind in ('punch_card_low', 'punch_card_expiry',
                                                  'meeting_confirm', 'meeting_moved', 'meeting_day', 'meeting_hour',
                                                  'signature_reminder', 'instant_reply_open', 'instant_reply_closed',
                                                  'collection_reminder', 'review_request', 'quote_reminder',
                                                  'document_link', 'recurring_card_update', 'consent_confirmation',
                                                  'deposit_reminder', 'nps_survey')) not valid;
alter table public.message_templates
  drop constraint if exists message_templates_message_type_check,
  add constraint message_templates_message_type_check
    check (message_type in ('meeting_reminder', 'requested_document', 'collection', 'verification_code', 'punch_card_notice', 'instant_reply', 'consent_confirm', 'booking_deposit', 'review_request', 'nps_survey', 'marketing')) not valid;
-- the survey is the system's own: the type and the mark go together (a person never writes notice_kind)
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'message_templates_nps_survey_mark'
                    and conrelid = 'public.message_templates'::regclass) then
    alter table public.message_templates add constraint message_templates_nps_survey_mark
      check ((message_type = 'nps_survey') = (notice_kind is not distinct from 'nps_survey')) not valid;
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The type: 021776's lists plus nps_survey (a marketing type, like review_request), its merge field and its closed field list
-- ----------------------------------------------------------------------------
create or replace function app.message_types() returns text[]
language sql immutable
set search_path = ''
as $$ select array['meeting_reminder', 'requested_document', 'collection', 'verification_code', 'punch_card_notice', 'instant_reply', 'consent_confirm', 'booking_deposit', 'review_request', 'nps_survey', 'marketing']::text[] $$;
revoke all on function app.message_types() from public, anon, authenticated;

-- 021776's list, plus {קישור לסקר}, mirrored by MESSAGE_MERGE_FIELDS
create or replace function app.message_merge_fields() returns text[]
language sql immutable
set search_path = ''
as $$
  select array['שם פרטי', 'שם מלא', 'שם הנציג', 'שם העסק', 'תאריך', 'שעה', 'מסמך', 'סכום', 'מועד תשלום', 'קישור להצעה',
               'טלפון העסק', 'כתובת העסק', 'תוקף', 'תוכן העדכון', 'קישור הסרה', 'קוד אימות', 'שם הכרטיסייה', 'כניסות',
               'מיקום', 'קישור', 'שם המסמך', 'קישור לביקורת', 'קישור למסמך', 'קישור לעדכון כרטיס', 'קישור לאישור', 'קישור לתשלום',
               'קישור לסקר']::text[]
$$;
revoke all on function app.message_merge_fields() from public, anon;

-- 021776's lists plus the survey's (mirrored by SERVICE_TYPE_FIELDS)
create or replace function app.message_type_fields(p_type text) returns text[]
language sql immutable
set search_path = ''
as $function$
  select case p_type
    when 'meeting_reminder' then array['שם פרטי', 'שם מלא', 'שם הנציג', 'שם העסק', 'טלפון העסק', 'כתובת העסק', 'תאריך', 'שעה', 'מיקום', 'קישור']::text[]
    when 'requested_document' then array['שם פרטי', 'שם מלא', 'שם הנציג', 'שם העסק', 'טלפון העסק', 'כתובת העסק', 'מסמך', 'קישור להצעה', 'תוקף']::text[]
    when 'collection' then array['שם פרטי', 'שם מלא', 'שם הנציג', 'שם העסק', 'טלפון העסק', 'כתובת העסק', 'מסמך', 'סכום', 'מועד תשלום']::text[]
    when 'verification_code' then array['שם העסק', 'קוד אימות']::text[]
    when 'punch_card_notice' then array['שם פרטי', 'שם העסק', 'טלפון העסק', 'שם הכרטיסייה', 'כניסות', 'תאריך']::text[]
    -- SPD-04 (owner (80) א, (261) א): the business's name and phone sign it; the return time
    when 'instant_reply' then array['שם פרטי', 'שם העסק', 'טלפון העסק', 'שעה']::text[]
    -- RET-02: a review request (a marketing type with its own closed list): the business signs it, the review link
    when 'review_request' then array['שם פרטי', 'שם העסק', 'טלפון העסק', 'קישור לביקורת']::text[]
    -- CAP-07 double opt-in (owner (888) ב): the business signs it; the confirmation link comes only through its field
    when 'consent_confirm' then array['שם פרטי', 'שם העסק', 'טלפון העסק', 'קישור לאישור']::text[]
    -- CAL-16 follow-up (owner (960) ב): the unpaid deposit's reminder: the business signs it; the meeting's day and time, the
    -- deposit's amount, and the provider's payment page only through its field
    when 'booking_deposit' then array['שם פרטי', 'שם העסק', 'טלפון העסק', 'תאריך', 'שעה', 'סכום', 'קישור לתשלום']::text[]
    -- RET-03 follow-up (owner (977) א): the NPS survey (a marketing type with its own closed list, like review_request): the
    -- business signs it; the answer page only through its field
    when 'nps_survey' then array['שם פרטי', 'שם העסק', 'טלפון העסק', 'קישור לסקר']::text[]
  end
$function$;
revoke all on function app.message_type_fields(text) from public, anon, authenticated;

-- 021235's rule; RET-03 follow-up: the NPS survey is judged like the review request (marketing, but its closed field list, no
-- link of its own and the service length cap)
create or replace function app.message_notice_template_problem(p_channel text, p_message_type text, p_notice_kind text,
                                                               p_subject text, p_body text, p_own_domain text,
                                                               p_business_email text)
returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_fields text[];
  v_text text := coalesce(p_subject, '') || chr(10) || coalesce(p_body, '');
  v_glue text;
begin
  -- RET-02: a review request is marketing, but judged like a service type (its closed field list, no link of its own,
  -- the service length cap); RET-03 follow-up: so is the NPS survey; every other marketing type is never judged here
  if not (coalesce(p_message_type, '') = any (app.service_message_types()) or p_message_type in ('review_request', 'nps_survey')) then
    return null;
  end if;
  -- SGN-03 review M1: the fields of the type, plus those only the system's own mark may hold
  v_fields := coalesce(app.message_type_fields(p_message_type), '{}'::text[]) || app.message_notice_fields(p_message_type, p_notice_kind);
  -- the same field pattern as app.message_unknown_field / MERGE_FIELD_PATTERN (a gender block always holds ":")
  if exists (select 1
               from regexp_matches(v_text, '\{([^{}:|\n]{1,30})\}', 'g') as m
              where not (m[1] = any (v_fields))) then
    return 'field_not_allowed';
  end if;
  -- SPD-04 (282) ב: an instant reply holds no price, percent discount or marketing word
  if p_message_type = 'instant_reply' and app.message_offer(v_text) then
    return 'offer';
  end if;
  -- owner (113) א: an address glued to text is another address, with its own message
  v_glue := app.message_address_glue(v_text, p_own_domain, p_business_email);
  if v_glue = 'glued_address' then
    return 'glued_address';
  end if;
  if v_glue = 'external_link' or app.message_external_link(v_text, p_own_domain, p_business_email) then
    return 'external_link';
  end if;
  if char_length(coalesce(p_body, '')) > coalesce(app.message_service_body_max(p_channel), 0) then
    return 'too_long';
  end if;
  return null;
end;
$$;
revoke all on function app.message_notice_template_problem(text, text, text, text, text, text, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The comment (owner (976) ב): apart from the score, no audit trigger, cascading with its response
-- ----------------------------------------------------------------------------
create table if not exists public.nps_response_comments (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  response_id      uuid not null,
  comment          text not null check (char_length(comment) between 1 and 500),
  created_at       timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, response_id),
  constraint nps_response_comments_response_fk foreign key (organization_id, response_id)
    references public.nps_responses (organization_id, id) on delete cascade
);

comment on table public.nps_response_comments is 'RET-03 (owner (976) ב): the customer''s optional comment on an NPS answer, apart from the score; never audited';

alter table public.nps_response_comments enable row level security;
revoke all on public.nps_response_comments from anon, authenticated;
grant select on public.nps_response_comments to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'nps_response_comments'
                    and policyname = 'nps_response_comments_select') then
    -- read by whoever reads the response (nps_responses_select: whoever reads the contact), through the caller's own RLS
    create policy nps_response_comments_select on public.nps_response_comments for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.nps_responses r
                          where r.organization_id = nps_response_comments.organization_id and r.id = nps_response_comments.response_id));
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The surveys sent, their links and their counters (schema app, RLS on, no grants)
-- ----------------------------------------------------------------------------
create table if not exists app.nps_requests (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete cascade,
  contact_id         uuid not null,
  channel            text not null check (channel in ('email', 'sms')),
  template_id        uuid,
  job_id             uuid,
  -- the SHA-256 of the link's token, set when the composer mints it (a new token per lease)
  token_hash         text unique,
  link_issued_at     timestamptz,
  created_by         uuid references auth.users (id) on delete set null,
  created_at         timestamptz not null default now(),
  -- 30 days from the send, then 30 days from when the link is minted
  expires_at         timestamptz not null default now() + interval '30 days',
  answered_at        timestamptz,
  response_id        uuid,
  window_started_at  timestamptz,
  window_count       integer not null default 0,
  unique (organization_id, id),
  constraint nps_requests_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade,
  constraint nps_requests_response_fk foreign key (organization_id, response_id)
    references public.nps_responses (organization_id, id) on delete set null (response_id)
);
create index if not exists nps_requests_contact_idx on app.nps_requests (organization_id, contact_id);
create index if not exists nps_requests_response_idx on app.nps_requests (organization_id, response_id);
create index if not exists nps_requests_sender_idx on app.nps_requests (created_by, created_at);
create index if not exists nps_requests_job_idx on app.nps_requests (job_id) where job_id is not null;
alter table app.nps_requests enable row level security;
revoke all on app.nps_requests from public, anon, authenticated, service_role;

create table if not exists app.nps_link_view_counts (
  request_id    uuid not null references app.nps_requests (id) on delete cascade,
  bucket        integer not null check (bucket between 0 and 1023),
  window_start  timestamptz not null,
  views         integer not null,
  primary key (request_id, bucket)
);
alter table app.nps_link_view_counts enable row level security;
revoke all on app.nps_link_view_counts from public, anon, authenticated, service_role;

-- a template seeded once per business and channel (a deleted one is not brought back)
create table if not exists app.nps_survey_template_seeds (
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  channel          text not null check (channel in ('email', 'sms')),
  seeded_at        timestamptz not null default now(),
  primary key (organization_id, channel)
);
alter table app.nps_survey_template_seeds enable row level security;
revoke all on app.nps_survey_template_seeds from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The DRAFT templates (= DEFAULT_NPS_SURVEY_TEMPLATES)
-- ----------------------------------------------------------------------------
create or replace function app.seed_nps_survey_templates(p_org uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_channel text;
  v_name text;
  v_sms_body constant text := 'שלום {שם פרטי}, כמה סביר שתמליצו על {שם העסק} לחבר? נשמח לדירוג קצר מ-0 עד 10: {קישור לסקר}';
  v_email_body constant text := 'שלום {שם פרטי}, כמה סביר שתמליצו על {שם העסק} לחבר או לקולגה? נשמח אם תקדישו חצי דקה לדירוג מ-0 עד 10, ואם תרצו, תוסיפו כמה מילים: {קישור לסקר}. לשאלות: {טלפון העסק}';
  -- RVW-190's rule: the templates are the server's, not the person's whose send woke the seed
  v_claims text;
  v_claim_sub text;
begin
  if p_org is null then
    return;
  end if;
  if not exists (select 1 from unnest(array['sms', 'email']) c
                  where not exists (select 1 from app.nps_survey_template_seeds s where s.organization_id = p_org and s.channel = c)) then
    return;
  end if;
  v_claims := current_setting('request.jwt.claims', true);
  v_claim_sub := current_setting('request.jwt.claim.sub', true);
  if v_claims is not null then
    perform set_config('request.jwt.claims', '', true);
  end if;
  if v_claim_sub is not null then
    perform set_config('request.jwt.claim.sub', '', true);
  end if;
  foreach v_channel in array array['sms', 'email'] loop
    continue when exists (select 1 from app.nps_survey_template_seeds s
                           where s.organization_id = p_org and s.channel = v_channel);
    -- a marked template the business already holds counts as seeded
    if exists (select 1 from public.message_templates t
                where t.organization_id = p_org and t.notice_kind = 'nps_survey' and t.channel = v_channel) then
      insert into app.nps_survey_template_seeds (organization_id, channel) values (p_org, v_channel)
      on conflict do nothing;
      continue;
    end if;
    v_name := case v_channel when 'email' then 'סקר המלצה (אימייל)' else 'סקר המלצה (SMS)' end;
    -- the cap's own lock (app.message_templates_cap), the count judged under it
    perform pg_advisory_xact_lock(hashtextextended('message_templates:' || p_org::text, 0));
    continue when (select count(*) from public.message_templates t where t.organization_id = p_org) >= 50;
    continue when exists (select 1 from public.message_templates t where t.organization_id = p_org and lower(t.name) = lower(v_name));
    begin
      insert into public.message_templates (organization_id, name, channel, message_type, subject, body, notice_kind, wording_version)
      values (p_org, v_name, v_channel, 'nps_survey',
              case when v_channel = 'email' then 'שאלה אחת קצרה מ-{שם העסק}' end,
              case when v_channel = 'email' then v_email_body else v_sms_body end, 'nps_survey', 'nps-draft-1');
      insert into app.nps_survey_template_seeds (organization_id, channel) values (p_org, v_channel)
      on conflict do nothing;
    exception when others then
      raise warning 'NPS survey template not seeded for business % (SQLSTATE %)', p_org, sqlstate;
    end;
  end loop;
  if v_claims is not null then
    perform set_config('request.jwt.claims', v_claims, true);
  end if;
  if v_claim_sub is not null then
    perform set_config('request.jwt.claim.sub', v_claim_sub, true);
  end if;
end;
$$;
revoke all on function app.seed_nps_survey_templates(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The staff send (from the contact card)
-- ----------------------------------------------------------------------------
-- a request still open: not answered, not past its end, its job not refused or dead
create or replace function app.nps_request_open(p_request app.nps_requests) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_request.id is not null and p_request.answered_at is null and p_request.expires_at > now()
     and (p_request.job_id is null
          or exists (select 1 from app.jobs j where j.id = p_request.job_id and j.status in ('queued', 'running', 'failed', 'done')))
$$;
revoke all on function app.nps_request_open(app.nps_requests) from public, anon, authenticated, service_role;

create or replace function app.nps_survey_enqueue(p_org uuid, p_contact uuid, p_channel text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_contact public.contacts;
  v_locale text;
  v_channels text[];
  v_channel text;
  v_address text;
  v_on boolean;
  v_template uuid;
  v_had_address boolean := false;
  v_had_consent boolean := false;
  v_english_gap boolean := false;
  v_chosen text;
  v_chosen_template uuid;
  v_request app.nps_requests;
  v_job uuid;
begin
  if v_uid is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_channel is not null and p_channel not in ('email', 'sms') then
    raise exception 'unknown channel' using errcode = '22023', hint = 'nps_survey:channel';
  end if;
  -- the person: an active member who writes in a writable business (app.can_write: never a viewer or a support session)
  if p_org is null or not coalesce(app.can_write(p_org), false) or not coalesce(app.org_writable(p_org), false) then
    return jsonb_build_object('ok', false, 'reason', 'not_permitted');
  end if;
  if not coalesce(app.org_has_feature(p_org, 'nps_surveys'), false) then
    return jsonb_build_object('ok', false, 'reason', 'feature_off');
  end if;
  select * into v_contact from public.contacts c
   where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null for key share;
  if v_contact.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  -- the caller reads the contact (its read rule, deputies or a live share) within their custom role's view scope (PRM-03)
  if not (coalesce(app.document_caller_reads(p_org, 'contact', p_contact), false)
          or exists (select 1 from app.my_shares('contact', 'view') sh where sh.organization_id = p_org and sh.id = p_contact))
     or not coalesce(app.my_record_scope_ok(p_org, 'contact', 'view', v_contact.owner_id, v_contact.team_id, v_contact.created_by, null), false) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  -- the marketing envelope needs the business's address and phone
  if cardinality(coalesce(app.marketing_details_missing(p_org), array[]::text[])) > 0 then
    return jsonb_build_object('ok', false, 'reason', 'business_details');
  end if;
  -- lock order: the person, then the contact
  perform pg_advisory_xact_lock(hashtextextended('nps_survey_sender:' || v_uid::text, 0));
  if (select count(*) from app.nps_requests r where r.created_by = v_uid and r.created_at > now() - interval '1 hour') >= 30 then
    return jsonb_build_object('ok', false, 'reason', 'rate');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('nps_survey:' || p_org::text || ':' || p_contact::text, 0));
  if exists (select 1 from app.nps_requests r
              where r.organization_id = p_org and r.contact_id = p_contact and app.nps_request_open(r)) then
    return jsonb_build_object('ok', false, 'reason', 'open');
  end if;

  v_locale := app.customer_locale(p_org, p_contact);
  perform app.seed_nps_survey_templates(p_org);
  v_channels := case
    when p_channel is not null then array[p_channel]
    when v_contact.preferred_channel = 'sms' then array['sms', 'email']
    else array['email', 'sms'] end;
  foreach v_channel in array v_channels loop
    if v_channel = 'email' then
      v_address := nullif(btrim(coalesce(v_contact.email, '')), '');
      continue when v_address is null or not coalesce(app.email_address_ok(v_address), false);
    else
      v_address := nullif(btrim(coalesce(v_contact.phone_e164, '')), '');
      continue when v_address is null or not coalesce(app.sms_channel_open(p_org), false);
    end if;
    v_had_address := true;
    -- marketing (owner (977) א): no opt-out and a recorded grant on the address (judged again at send time)
    v_on := app.consent_suppressed(p_org, v_channel, v_address);
    continue when v_on is null or v_on or app.consent_granted(p_org, v_channel, v_address) is not true;
    v_had_consent := true;
    -- HEB-07 strict: an English customer gets only an English template, seeded when first needed
    if v_locale = 'en' then
      perform app.seed_english_notice_templates(p_org, 'nps_survey', v_channel, true);
    end if;
    select t.id into v_template from public.message_templates t
     where t.organization_id = p_org and t.notice_kind = 'nps_survey' and t.message_type = 'nps_survey'
       and t.channel = v_channel and t.is_active
       and app.template_locale_ok(t.locale, v_locale)
       and app.message_template_sendable(p_org, t.id) is null
     order by t.created_at, t.id
     limit 1;
    if v_template is null then
      if v_locale = 'en' then
        v_english_gap := true;
      end if;
      continue;
    end if;
    v_chosen := v_channel;
    v_chosen_template := v_template;
    exit;
  end loop;
  if v_chosen is null then
    return jsonb_build_object('ok', false, 'reason',
      case when not v_had_address then 'no_address'
           when not v_had_consent then 'no_consent'
           when v_english_gap then 'no_english_template'
           else 'no_template' end);
  end if;

  -- no worker asked for the channel in the last day: nothing would send it
  if not coalesce(app.message_channel_asked(v_chosen), false) then
    return jsonb_build_object('ok', false, 'reason', 'unavailable');
  end if;

  insert into app.nps_requests (organization_id, contact_id, channel, template_id, created_by)
  values (p_org, p_contact, v_chosen, v_chosen_template, v_uid)
  returning * into v_request;
  v_job := app.enqueue_job(p_org, 'message.send', jsonb_build_object(
    'channel', v_chosen,
    'message_type', 'nps_survey',
    'template_id', v_chosen_template,
    'contact_id', p_contact,
    'nps_request_id', v_request.id,
    'event_at', to_char(v_request.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
  update app.nps_requests r set job_id = v_job where r.id = v_request.id;
  return jsonb_build_object('ok', true, 'request_id', v_request.id, 'channel', v_chosen);
end;
$$;
revoke all on function app.nps_survey_enqueue(uuid, uuid, text) from public, anon, authenticated, service_role;
-- for the invoker wrapper below only (schema app is not in the API; it judges the person and the contact itself)
grant execute on function app.nps_survey_enqueue(uuid, uuid, text) to authenticated;

create or replace function public.nps_survey_send(p_org uuid, p_contact uuid, p_channel text default null) returns jsonb
language plpgsql volatile security invoker
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- the contact, as the caller reads it (RLS: shares, deputies, custom roles)
  perform 1 from public.contacts c where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return app.nps_survey_enqueue(p_org, p_contact, p_channel);
end;
$$;
revoke all on function public.nps_survey_send(uuid, uuid, text) from public, anon;
grant execute on function public.nps_survey_send(uuid, uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- The composers' rule and the link (minted last)
-- ----------------------------------------------------------------------------
create or replace function app.nps_survey_refusal(p_org uuid, p_job app.jobs, p_lead uuid, p_contact uuid,
                                                  p_template public.message_templates)
returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_request app.nps_requests;
begin
  select * into v_request from app.nps_requests r
   where r.organization_id = p_org and r.job_id = p_job.id and r.id::text = (p_job.payload ->> 'nps_request_id');
  if v_request.id is null or v_request.channel is distinct from (p_job.payload ->> 'channel') then
    return 'request_changed';
  end if;
  if p_lead is not null or v_request.contact_id is distinct from p_contact then
    return 'customer_changed';
  end if;
  if v_request.answered_at is not null then
    return 'survey_answered';
  end if;
  if v_request.expires_at <= now() then
    return 'survey_expired';
  end if;
  if p_template.notice_kind is distinct from 'nps_survey' or p_template.message_type is distinct from 'nps_survey' then
    return 'template_changed';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'nps_surveys'), false) then
    return 'feature_off';
  end if;
  if not coalesce(app.org_public_pages_open(p_org), false) then
    return 'survey_pages_closed';
  end if;
  return null;
end;
$$;
revoke all on function app.nps_survey_refusal(uuid, app.jobs, uuid, uuid, public.message_templates) from public, anon, authenticated, service_role;

create or replace function app.nps_survey_link_issue(p_org uuid, p_job uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_request app.nps_requests;
  v_token text;
begin
  select * into v_request from app.nps_requests r where r.organization_id = p_org and r.job_id = p_job for update;
  if v_request.id is null or v_request.answered_at is not null or v_request.expires_at <= now() then
    return null;
  end if;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  update app.nps_requests r
     set token_hash = encode(sha256(convert_to(v_token, 'UTF8')), 'hex'),
         link_issued_at = now(),
         expires_at = now() + interval '30 days'
   where r.id = v_request.id;
  return v_token;
end;
$$;
revoke all on function app.nps_survey_link_issue(uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The page (hard rule 5's pattern): one not-found rule, the limits after the lookup
-- ----------------------------------------------------------------------------
-- The sender, scoped to one link: nothing matches across links or businesses
create or replace function app.nps_link_sender(p_request uuid, p_hash text) returns text
language sql immutable
set search_path = ''
as $$
  select case when p_hash is null or p_request is null then null
              else encode(sha256(convert_to('nps:' || p_request::text || ':' || p_hash, 'UTF8')), 'hex') end
$$;
revoke all on function app.nps_link_sender(uuid, text) from public, anon, authenticated, service_role;

-- The one rule for a link (an answered link still answers 'answered' while this holds)
create or replace function app.nps_link_usable(p_request app.nps_requests) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_request.id is not null
     and p_request.token_hash is not null
     and p_request.expires_at > now()
     and coalesce(app.org_public_pages_open(p_request.organization_id), false)
     and coalesce(app.org_has_feature(p_request.organization_id, 'nps_surveys'), false)
     and exists (select 1 from public.contacts c
                  where c.organization_id = p_request.organization_id and c.id = p_request.contact_id and c.deleted_at is null)
$$;
revoke all on function app.nps_link_usable(app.nps_requests) from public, anon, authenticated, service_role;

create or replace function app.nps_link_take(p_token text, p_ip_hash text, out request app.nps_requests, out verdict text)
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_count integer;
  v_bucket integer;
  v_views integer;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'link not found' using errcode = 'P0002';
  end if;
  select * into request from app.nps_requests r where r.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if not coalesce(app.nps_link_usable(request), false) then
    raise exception 'link not found' using errcode = 'P0002';
  end if;
  -- 120 calls per link in 10 minutes, counted before anything else is read
  update app.nps_requests r
     set window_started_at = case when r.window_started_at > now() - interval '10 minutes' then r.window_started_at else now() end,
         window_count = case when r.window_started_at > now() - interval '10 minutes' then r.window_count + 1 else 1 end
   where r.id = request.id
  returning r.window_count into v_count;
  if v_count > 120 then
    verdict := 'rate';
    return;
  end if;
  -- FXS-11: 60 calls per sender in 10 minutes, by the server's keyed IP hash scoped to this link
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(app.nps_link_sender(request.id, p_ip_hash), 0) % 1024) + 1024) % 1024;
    insert into app.nps_link_view_counts as vc (request_id, bucket, window_start, views)
    values (request.id, v_bucket, now(), 1)
    on conflict (request_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > 60 then
      verdict := 'rate';
      return;
    end if;
  end if;
  verdict := case when request.answered_at is not null then 'answered' else 'ok' end;
end;
$$;
revoke all on function app.nps_link_take(text, text) from public, anon, authenticated, service_role;

-- The business's display fields only (never an id or a person's name), and the customer's language (HEB-07)
create or replace function app.nps_public_business(p_request app.nps_requests) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_org public.organizations;
  v_built_with boolean;
begin
  select * into v_org from public.organizations o where o.id = p_request.organization_id;
  begin
    v_built_with := coalesce(app.show_built_with(p_request.organization_id), true);
  exception when others then
    v_built_with := true;
  end;
  return jsonb_build_object(
    'business', v_org.name,
    'brand', jsonb_build_object('logo', v_org.logo_path, 'color', v_org.brand_color),
    'built_with', v_built_with,
    'locale', app.customer_locale(p_request.organization_id, p_request.contact_id));
end;
$$;
revoke all on function app.nps_public_business(app.nps_requests) from public, anon, authenticated, service_role;

create or replace function public.nps_public(p_token text, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_take record;
begin
  v_take := app.nps_link_take(p_token, p_ip_hash);
  if v_take.verdict = 'rate' then
    return jsonb_build_object('rate_limited', true);
  end if;
  if v_take.verdict = 'answered' then
    return jsonb_build_object('status', 'answered') || app.nps_public_business(v_take.request);
  end if;
  -- LEGAL-2 (4): the business's display name and contact for the privacy notice under the form (section 11)
  return jsonb_build_object('status', 'open', 'notice', app.privacy_notice_contact((v_take.request).organization_id))
         || app.nps_public_business(v_take.request);
end;
$$;
revoke all on function public.nps_public(text, text) from public, anon, authenticated;
grant execute on function public.nps_public(text, text) to service_role;

-- Owner (984) ג: an answer of 0..6 tells the contact's owner while an active non-viewer member who reads the contact, else the
-- active owners and admins: one `system` notice naming only the contact's name and the score (never the comment), linking to the
-- contact; nothing for 7..10
create or replace function app.nps_low_score_notice(p_org uuid, p_contact uuid, p_score integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_contact public.contacts;
  v_name text;
  v_owner_ok boolean := false;
  v_count integer := 0;
begin
  if p_score is null or p_score > 6 then
    return 0;
  end if;
  select * into v_contact from public.contacts c where c.organization_id = p_org and c.id = p_contact;
  if v_contact.id is null then
    return 0;
  end if;
  v_name := coalesce(nullif(btrim(coalesce(v_contact.full_name, '')), ''), 'ללא שם');
  if v_contact.owner_id is not null
     and exists (select 1 from public.memberships m
                  where m.organization_id = p_org and m.user_id = v_contact.owner_id and m.status = 'active' and m.role <> 'viewer')
     and coalesce(app.user_can_read_record(p_org, v_contact.owner_id, v_contact.owner_id, v_contact.team_id), false)
     -- PRM-03: the owner's custom role must let them see the contact
     and coalesce(app.user_role_scope_covers(p_org, v_contact.owner_id, 'contact', 'view', v_contact.owner_id, v_contact.team_id,
                                             v_contact.created_by), false) then
    v_owner_ok := true;
  end if;
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select p_org, u.user_id, 'system', 'סקר המלצה: התקבל ציון נמוך', v_name || ': ציון ' || p_score || ' מתוך 10.', 'contact', p_contact
    from (select v_contact.owner_id as user_id where v_owner_ok
          union
          select m.user_id from public.memberships m
           where not v_owner_ok and m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin')) u;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function app.nps_low_score_notice(uuid, uuid, integer) from public, anon, authenticated, service_role;

create or replace function public.nps_public_submit(p_token text, p_ip_hash text default null, p_score integer default null,
                                                    p_comment text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_take record;
  v_request app.nps_requests;
  v_comment text;
  v_response uuid;
  v_today date;
begin
  v_take := app.nps_link_take(p_token, p_ip_hash);
  if v_take.verdict = 'rate' then
    return jsonb_build_object('rate_limited', true);
  end if;
  -- one answer per link: the request taken under its lock, judged again
  select * into v_request from app.nps_requests r where r.id = (v_take.request).id for update;
  if not coalesce(app.nps_link_usable(v_request), false) then
    raise exception 'link not found' using errcode = 'P0002';
  end if;
  if v_request.answered_at is not null then
    return jsonb_build_object('status', 'answered');
  end if;
  if p_score is null or p_score < 0 or p_score > 10 then
    return jsonb_build_object('status', 'invalid', 'field', 'score');
  end if;
  -- the comment: control, direction and zero-width characters removed (a line break kept), trimmed, empty = none
  -- the project's invisible class (control, bidi, zero-width, soft hyphen, Arabic letter mark, Mongolian separator, variation
  -- selectors, tags), line by line so the comment's line breaks stay
  -- (a lone carriage return is a line break; spaces and line breaks are trimmed from both ends, so a comment of only those is
  -- not stored)
  v_comment := nullif(btrim(array_to_string(array(
    select regexp_replace(u.l, app.signup_invisible_class(), '', 'g')
      from unnest(string_to_array(replace(replace(coalesce(p_comment, ''), chr(13) || chr(10), chr(10)), chr(13), chr(10)), chr(10)))
           with ordinality as u(l, n)
     order by u.n), chr(10)), ' ' || chr(10)), '');
  if v_comment is not null and char_length(v_comment) > 500 then
    return jsonb_build_object('status', 'invalid', 'field', 'comment');
  end if;
  v_today := app.nps_today(v_request.organization_id);
  insert into public.nps_responses (organization_id, contact_id, score, responded_on, source)
  values (v_request.organization_id, v_request.contact_id, p_score, v_today, 'survey')
  returning id into v_response;
  if v_comment is not null then
    insert into public.nps_response_comments (organization_id, response_id, comment)
    values (v_request.organization_id, v_response, v_comment);
  end if;
  update app.nps_requests r set answered_at = now(), response_id = v_response where r.id = v_request.id;
  -- owner (984) ג: a low score tells someone; never fails the answer (a lock or serialization conflict is raised so it is retried)
  begin
    perform app.nps_low_score_notice(v_request.organization_id, v_request.contact_id, p_score);
  exception
    when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then raise;
    when others then raise warning 'NPS low-score notice not sent (SQLSTATE %)', sqlstate;
  end;
  return jsonb_build_object('status', 'saved');
end;
$$;
revoke all on function public.nps_public_submit(text, text, integer, text) from public, anon, authenticated;
grant execute on function public.nps_public_submit(text, text, integer, text) to service_role;

-- ----------------------------------------------------------------------------
-- The card: 021670's body plus the latest response's comment and source (invoker: RLS decides)
-- ----------------------------------------------------------------------------
create or replace function public.nps_contact_summary(p_org uuid, p_contact uuid) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_last record;
  v_months integer := app.nps_interval_months(p_org);
begin
  if not app.is_member(p_org) or not app.org_has_feature(p_org, 'nps_surveys') then
    return jsonb_build_object('allowed', false);
  end if;
  select r.id, r.score, r.responded_on, r.source into v_last
    from public.nps_responses r
   where r.organization_id = p_org and r.contact_id = p_contact
   order by r.responded_on desc, r.created_at desc
   limit 1;
  return jsonb_build_object(
    'allowed', true,
    'score', v_last.score,
    'responded_on', v_last.responded_on,
    'source', v_last.source,
    'comment', (select c.comment from public.nps_response_comments c
                 where c.organization_id = p_org and c.response_id = v_last.id),
    'count', (select count(*) from public.nps_responses r where r.organization_id = p_org and r.contact_id = p_contact),
    'due', v_last.responded_on is null or v_last.responded_on <= app.nps_today(p_org) - make_interval(months => v_months));
end;
$$;
revoke all on function public.nps_contact_summary(uuid, uuid) from public, anon;
grant execute on function public.nps_contact_summary(uuid, uuid) to authenticated;

-- A merge moves the duplicate's scores (021667's body) and its survey requests to the kept contact (the `merged` entry)
create or replace function app.merge_nps_responses() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  if v_merged <> new.contact_id then
    update public.nps_responses r set contact_id = new.contact_id
     where r.organization_id = new.organization_id and r.contact_id = v_merged;
    update app.nps_requests r set contact_id = new.contact_id
     where r.organization_id = new.organization_id and r.contact_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_nps_responses() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The job's payload: 021776's body plus nps_request_id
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
                               'recurring_charge_id', 'consent_confirmation_id', 'campaign_id', 'campaign_recipient_id',
                               'booking_deposit_id', 'nps_request_id'))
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
               -- (821) א: by WhatsApp too, through the business's approved collection template
               and (p_payload ->> 'channel') in ('email', 'sms', 'whatsapp')))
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
      -- CAP-07 double opt-in: the confirmation an awaiting consent's message is (the composers re-read it and mint the CNS-10
      -- link); type consent_confirm only and always with it (owner (888) ב), to the record that ticked the box, by email or SMS,
      -- with no files, rule, button, person, deal, sender check or other subject
      and (not (p_payload ? 'consent_confirmation_id')
           or (jsonb_typeof(p_payload -> 'consent_confirmation_id') = 'string'
               and (p_payload ->> 'consent_confirmation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'consent_confirm'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id', 'signature_document_id',
                                           'collection_document_id', 'form_submission_id', 'review_request_id', 'punch_card_id',
                                           'meeting_id', 'quote_id', 'document_id', 'recurring_charge_id'])))
      and ((p_payload ->> 'message_type') is distinct from 'consent_confirm' or p_payload ? 'consent_confirmation_id')
      -- CAL-16 follow-up (owner (960) ב): the unpaid deposit a reminder is about (the composers re-read its hold row, the meeting
      -- and the link); type booking_deposit only and always with it, to the meeting's own lead or contact, by email or SMS, with
      -- no files, person, rule, button, deal, sender check or other subject
      and (not (p_payload ? 'booking_deposit_id')
           or (jsonb_typeof(p_payload -> 'booking_deposit_id') = 'string'
               and (p_payload ->> 'booking_deposit_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'booking_deposit'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id', 'signature_document_id',
                                           'collection_document_id', 'form_submission_id', 'review_request_id', 'punch_card_id',
                                           'meeting_id', 'quote_id', 'document_id', 'recurring_charge_id', 'consent_confirmation_id',
                                           'campaign_id', 'campaign_recipient_id'])))
      and ((p_payload ->> 'message_type') is distinct from 'booking_deposit' or p_payload ? 'booking_deposit_id')
      -- RET-03 follow-up (owner (977) א): the NPS survey a message is (the composers re-read its request row and mint the link);
      -- type nps_survey only and always with it, to the request's contact, by email or SMS, with no files, person, rule, button,
      -- deal, sender check or other subject
      and (not (p_payload ? 'nps_request_id')
           or (jsonb_typeof(p_payload -> 'nps_request_id') = 'string'
               and (p_payload ->> 'nps_request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'nps_survey'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id', 'signature_document_id',
                                           'collection_document_id', 'form_submission_id', 'review_request_id', 'punch_card_id',
                                           'meeting_id', 'quote_id', 'document_id', 'recurring_charge_id', 'consent_confirmation_id',
                                           'campaign_id', 'campaign_recipient_id', 'booking_deposit_id'])))
      and ((p_payload ->> 'message_type') is distinct from 'nps_survey' or p_payload ? 'nps_request_id')
      -- CMP-02: a campaign's message names its campaign and its recipient row, both or neither (the send check re-reads both,
      -- app.campaign_job_refusal); marketing only, to the recipient's own lead or contact, with no files, person, rule,
      -- button, deal, event time, sender check or other subject
      and ((p_payload ? 'campaign_id') = (p_payload ? 'campaign_recipient_id'))
      and (not (p_payload ? 'campaign_id')
           or (jsonb_typeof(p_payload -> 'campaign_id') = 'string'
               and (p_payload ->> 'campaign_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and jsonb_typeof(p_payload -> 'campaign_recipient_id') = 'string'
               and (p_payload ->> 'campaign_recipient_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'marketing'
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id', 'signature_document_id',
                                           'collection_document_id', 'form_submission_id', 'review_request_id', 'punch_card_id',
                                           'meeting_id', 'quote_id', 'document_id', 'recurring_charge_id', 'consent_confirmation_id',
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
      -- (821) א: an automation's WhatsApp step too
      and (not (p_payload ? 'automation_id') or (p_payload ->> 'channel') in ('sms', 'email', 'whatsapp'))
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

-- The columns that hold an app.jobs id: 021776's list plus the survey requests
CREATE OR REPLACE FUNCTION app.job_reference_columns()
 RETURNS TABLE(table_name text, column_name text)
 LANGUAGE sql
 IMMUTABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  values
    ('app.ad_events', 'job_id'),
    ('app.ad_spend_pulls', 'job_id'),
    ('app.ai_step_jobs', 'job_id'),
    ('app.billing_notice_sends', 'job_id'),
    ('app.billing_requests', 'job_id'),
    ('app.booking_deposit_holds', 'job_id'),
    ('app.collection_reminders_sent', 'customer_job_id'),
    ('app.consent_confirmations', 'job_id'),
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
    ('app.nps_requests', 'job_id'),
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
    ('public.campaign_recipients', 'job_id'),
    ('public.computed_field_states', 'job_id'),
    ('public.external_calendars', 'job_id'),
    ('public.messages', 'job_id'),
    ('public.recurring_charges', 'job_id'),
    ('public.webhook_deliveries', 'job_id'),
    -- not named *job_id*: WhatsApp wallet charges and refunds name their job here (app.whatsapp_balance_charge(.., p_job))
    ('app.whatsapp_balance_movements', 'ref_id')
$function$;
revoke all on function app.job_reference_columns() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The composers: 021776's bodies plus the survey's branch and its link (minted last)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.email_compose_core(p_job uuid, p_lease uuid, p_site_url text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_job app.jobs;
  v_org public.organizations;
  v_settings public.org_document_settings;
  v_type text;
  v_zone text;
  v_site text;
  v_today date;
  v_lead uuid;
  v_contact uuid;
  v_deal uuid;
  v_email text;
  v_address text;
  v_first text;
  v_full text;
  v_gender text;
  v_owner uuid;
  v_rep uuid;
  v_sender uuid;
  v_sender_admin boolean := false;
  v_reply text;
  v_reply_owner uuid;
  v_template public.message_templates;
  v_problem text;
  v_values jsonb;
  v_subject text;
  v_body text;
  v_subject_out text;
  v_text text;
  v_links jsonb := '{}'::jsonb;
  v_link_token text;
  v_unsubscribe_url text;
  v_link_urls jsonb := '[]'::jsonb;
  v_answer jsonb;
  v_placeholder constant text := repeat('x', 64);
  v_meeting public.meetings;
  v_mrow app.meeting_customer_messages;
  v_doc public.signature_documents;
  v_doc_contact uuid;
  -- SUB-08, owner (789) ב: the provider's stored card page and the failed charge's amount
  v_card_url text;
  v_card_amount bigint;
  -- CAL-16 follow-up (owner (960) ב): the unpaid deposit's payment page and amount
  v_deposit_url text;
  v_deposit_amount bigint;
  v_adoc public.accounting_documents;
  v_offset integer;
  v_card public.punch_cards;
  v_left integer;
  v_submission public.form_submissions;
  v_review app.review_requests;
  v_rsettings public.review_request_settings;
  v_deal_contact uuid;
  v_on boolean;
  v_sender_active boolean := false;
  v_file_owner uuid;
  v_file_team uuid;
  -- PRM-03 (follow-up): the deal's sales process, for its pipeline rule
  v_file_pipeline uuid;
  v_files uuid[] := '{}';
  v_library uuid[] := '{}';
  v_found integer;
  v_bytes bigint := 0;
  v_more bigint := 0;
  v_attachments jsonb := '[]'::jsonb;
  v_quote public.quotes;
  v_quote_system boolean := false;
  v_ldoc public.accounting_documents;
  v_doc_system boolean := false;
  -- EML-06: the sending person's own signature, and the mark that holds its place until the text is filled
  v_signature text;
  v_sig_mark constant text := chr(1) || 'mexuz-signature' || chr(1);
  v_unsigned text;
begin
  -- FOR UPDATE: the composer writes the row (composed_lease, email_counted_on)
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now()
     or v_job.send_checked_lease is distinct from p_lease
     -- only a job the send check counted, and once per lease
     or not v_job.usage_counted or v_job.composed_lease is not distinct from p_lease then
    return jsonb_build_object('refused', 'stale');
  end if;
  if (v_job.payload ->> 'channel') is distinct from 'email' then
    update app.jobs j set composed_lease = p_lease where j.id = p_job;
    return jsonb_build_object('refused', 'not_email');
  end if;
  update app.jobs j
     set composed_lease = p_lease,
         email_counted_on = coalesce(j.email_counted_on,
                                     (select (now() at time zone app.intake_zone(o.timezone))::date
                                        from public.organizations o where o.id = j.organization_id))
   where j.id = p_job;
  v_type := coalesce(v_job.payload ->> 'message_type', 'marketing');
  select * into v_org from public.organizations o where o.id = v_job.organization_id and o.deleted_at is null;
  -- RVW-105, owner (399) א: a business in ADM-03's deletion wait is not writable, but its message waits ('paused', which the
  -- worker tries again and which gives the count back), as during HEB-09's pause
  if v_org.id is not null and coalesce(app.org_deletion_waiting(v_org.id), false) then
    return jsonb_build_object('refused', 'paused');
  end if;
  if v_org.id is null or not coalesce(app.org_writable(v_org.id), false) then
    return jsonb_build_object('refused', 'not_writable');
  end if;
  if coalesce(app.customer_sending_paused(v_org.id), true) then
    return jsonb_build_object('refused', 'paused');
  end if;
  v_zone := app.intake_zone(v_org.timezone);
  v_today := (now() at time zone v_zone)::date;
  v_site := case when p_site_url ~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?$'
                   or p_site_url ~ '^http://(localhost|127[.]0[.]0[.]1)(:[0-9]{1,5})?$'
                 then p_site_url end;
  -- a verification code is an SMS of a sender check only (SMS-01b); no email carries one
  if v_type = 'verification_code' or v_job.payload ? 'sender_check_id' then
    return jsonb_build_object('refused', 'unsupported');
  end if;

  -- the record the message is for, live, with its CURRENT email
  v_lead := case when (v_job.payload ->> 'lead_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                 then (v_job.payload ->> 'lead_id')::uuid end;
  v_contact := case when (v_job.payload ->> 'contact_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    then (v_job.payload ->> 'contact_id')::uuid end;
  if num_nonnulls(v_lead, v_contact) <> 1 then
    return jsonb_build_object('refused', 'no_customer');
  end if;
  if v_lead is not null then
    select l.email, split_part(btrim(coalesce(l.full_name, '')), ' ', 1), l.full_name, l.gender, l.owner_id
      into v_email, v_first, v_full, v_gender, v_owner
      from public.leads l where l.organization_id = v_org.id and l.id = v_lead and l.deleted_at is null for key share;
  else
    select c.email, coalesce(nullif(btrim(coalesce(c.first_name, '')), ''), split_part(btrim(coalesce(c.full_name, '')), ' ', 1)),
           c.full_name, c.gender, c.owner_id
      into v_email, v_first, v_full, v_gender, v_owner
      from public.contacts c where c.organization_id = v_org.id and c.id = v_contact and c.deleted_at is null for key share;
  end if;
  if not found then
    return jsonb_build_object('refused', 'record_gone');
  end if;
  -- the address job_message_may_send judged (the same column, trimmed)
  v_address := nullif(btrim(coalesce(v_email, '')), '');
  if v_address is null then
    return jsonb_build_object('refused', 'no_address');
  end if;
  if not app.email_address_ok(v_address) then
    return jsonb_build_object('refused', 'bad_address');
  end if;
  -- the consent rule of the message's type, judged again on the address returned (cannot check = refused)
  if v_type = any (app.service_message_types()) then
    v_on := app.consent_service_blocked(v_org.id, 'email', v_address);
    if v_on is null then
      return jsonb_build_object('refused', 'consent_unknown');
    elsif v_on then
      return jsonb_build_object('refused', 'consent_blocked');
    end if;
  else
    v_on := app.consent_suppressed(v_org.id, 'email', v_address);
    if v_on is null then
      return jsonb_build_object('refused', 'consent_unknown');
    elsif v_on then
      return jsonb_build_object('refused', 'consent_suppressed');
    elsif app.consent_granted(v_org.id, 'email', v_address) is not true then
      return jsonb_build_object('refused', 'consent_missing');
    end if;
  end if;
  -- EML-02: an email sent from a deal goes to the deal's contact: still the deal's contact, the deal still live
  if v_job.payload ? 'deal_id' then
    select dl.id, dl.contact_id into v_deal, v_deal_contact from public.deals dl
     where dl.organization_id = v_org.id and dl.id::text = (v_job.payload ->> 'deal_id') and dl.deleted_at is null;
    if v_deal is null or v_deal_contact is null or v_deal_contact is distinct from v_contact then
      return jsonb_build_object('refused', 'customer_changed');
    end if;
  end if;

  -- the template: still there, an email template of the job's type, sendable now
  select * into v_template from public.message_templates t
   where t.organization_id = v_org.id and t.id::text = (v_job.payload ->> 'template_id');
  if v_template.id is null then
    return jsonb_build_object('refused', 'not_found');
  end if;
  if v_template.channel <> 'email' or v_template.message_type <> v_type then
    return jsonb_build_object('refused', 'template_changed');
  end if;
  v_problem := app.message_template_sendable(v_org.id, v_template.id);
  if v_problem is not null then
    return jsonb_build_object('refused', v_problem);
  end if;
  -- EML-02 / AUT-08: a card's or a rule's email never goes from a template the system sends itself, and collection needs the
  -- plan keys of every collection feature
  -- DOC-15 part 3: a person's document email goes from the system's marked template; app.document_message_refusal judges it
  if v_job.payload ?| array['reply_to_user_id', 'automation_id'] and not (v_job.payload ? 'document_id') then
    if v_template.notice_kind is not null then
      return jsonb_build_object('refused', 'template_changed');
    end if;
    if v_type = 'collection' and not (coalesce(app.org_has_feature(v_org.id, 'collection'), false)
                                      and coalesce(app.org_has_feature(v_org.id, 'documents'), false)
                                      and coalesce(app.org_has_feature(v_org.id, 'payments'), false)) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
  end if;

  -- the person who sent it from the card: the reply-to address while an active member, and the rep's name
  v_sender := case when (v_job.payload ->> 'reply_to_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   then (v_job.payload ->> 'reply_to_user_id')::uuid end;
  if v_sender is not null then
    select true, ms.role in ('owner', 'admin') into v_on, v_sender_admin
      from public.memberships ms
     where ms.organization_id = v_org.id and ms.user_id = v_sender and ms.status = 'active';
    if coalesce(v_on, false) then
      select nullif(btrim(coalesce(u.email, '')), '') into v_reply from auth.users u where u.id = v_sender;
      if not coalesce(app.email_address_ok(v_reply), false) then
        v_reply := null;
      end if;
    end if;
    v_sender_admin := coalesce(v_sender_admin, false);
    v_sender_active := coalesce(v_on, false);
    -- EML-06: a person's send (a card's, or a quote's or document's that names the person) carries that person's own
    -- signature (profiles.signature), cleaned to plain text, only while they are an active member; never an automation's.
    -- A service message never carries an outside link (MSG-02): a signature holding one is left out of it (a marketing
    -- message keeps it)
    if v_sender_active then
      select app.email_signature_text(p.signature) into v_signature from public.profiles p where p.id = v_sender;
      if v_signature is not null and v_type = any (app.service_message_types())
         and coalesce(app.message_external_link(v_signature,
                                                (select app.website_domain(o.website) from public.organizations o where o.id = v_org.id),
                                                (select s.email from public.org_document_settings s where s.organization_id = v_org.id)),
                      true) then
        v_signature := null;
      end if;
    end if;
  end if;
  -- EML-06: a scheduled card email goes only while the person who scheduled it is still an active member who is not a
  -- viewer; else it is refused, final (as WhatsApp's whatsapp_sender_gone). An email sent at once keeps 021531's rule.
  if v_job.scheduled_at is not null
     and (v_sender is null
          or not exists (select 1 from public.memberships ms
                          where ms.organization_id = v_org.id and ms.user_id = v_sender
                            and ms.status = 'active' and ms.role <> 'viewer')) then
    return jsonb_build_object('refused', 'sender_gone');
  end if;
  -- owner (8) ב (13 November 2026): an automation's email answers to the record's owner (a deal's email: the deal's owner)
  -- while that person is an active member who is not a viewer, with a plain address, else no reply-to; a card send keeps
  -- the sender's address
  if v_sender is null and v_job.payload ? 'automation_id' then
    if v_deal is not null then
      select dl.owner_id into v_reply_owner from public.deals dl where dl.organization_id = v_org.id and dl.id = v_deal;
    else
      v_reply_owner := v_owner;
    end if;
    if v_reply_owner is not null and exists (select 1 from public.memberships ms
                                              where ms.organization_id = v_org.id and ms.user_id = v_reply_owner
                                                and ms.status = 'active' and ms.role <> 'viewer') then
      select nullif(btrim(coalesce(u.email, '')), '') into v_reply from auth.users u where u.id = v_reply_owner;
      if not coalesce(app.email_address_ok(v_reply), false) then
        v_reply := null;
      end if;
    end if;
  end if;
  -- EML-02 (15 November 2026): {שם הנציג} is the person who sent it from the card; for an automation's email (button runs
  -- too) the reply-to's person of (8) ב, the record's owner (a deal's email: the deal's owner), not a viewer (below)
  v_rep := case when v_sender is not null then v_sender
                when v_job.payload ? 'automation_id' then v_reply_owner
                else v_owner end;

  -- owner (195) א: the files, judged again on the send day
  select coalesce(array_agg(distinct (f #>> '{}')::uuid), '{}') into v_files
    from jsonb_array_elements(case when jsonb_typeof(v_job.payload -> 'file_ids') = 'array' then v_job.payload -> 'file_ids'
                                   else '[]'::jsonb end) f;
  select coalesce(array_agg(distinct (f #>> '{}')::uuid), '{}') into v_library
    from jsonb_array_elements(case when jsonb_typeof(v_job.payload -> 'library_file_ids') = 'array'
                                   then v_job.payload -> 'library_file_ids' else '[]'::jsonb end) f;
  if cardinality(v_files) + cardinality(v_library) > 0 and v_sender is null then
    -- files go only with a person's card send (an automation's email carries none, owner (198) ב)
    return jsonb_build_object('refused', 'attachment_changed');
  end if;
  if cardinality(v_files) + cardinality(v_library) > app.record_email_max_files() then
    return jsonb_build_object('refused', 'attachment_changed');
  end if;
  -- RVW-110: the files of a card send go only while the person who sent it is still an active member of the business; a
  -- person suspended or removed since never sends a file (a private note's file of theirs included)
  if cardinality(v_files) + cardinality(v_library) > 0 and not v_sender_active then
    return jsonb_build_object('refused', 'attachment_changed');
  end if;
  -- and only while that person still reads the record the files are on (the record's select rule for that person:
  -- app.user_can_read_record, or an HEB-08 deputy's reading), e.g. not after a team change took it out of their sight
  if cardinality(v_files) + cardinality(v_library) > 0 then
    if v_deal is not null then
      select dl.owner_id, dl.team_id, dl.pipeline_id into v_file_owner, v_file_team, v_file_pipeline from public.deals dl
       where dl.organization_id = v_org.id and dl.id = v_deal;
    elsif v_lead is not null then
      select l.owner_id, l.team_id into v_file_owner, v_file_team from public.leads l
       where l.organization_id = v_org.id and l.id = v_lead;
    else
      select c.owner_id, c.team_id into v_file_owner, v_file_team from public.contacts c
       where c.organization_id = v_org.id and c.id = v_contact;
    end if;
    if not (coalesce(app.user_can_read_record(v_org.id, v_sender, v_file_owner, v_file_team), false)
            or coalesce(app.user_deputy_reads(v_org.id, v_sender,
                                              case when v_deal is not null then 'deal' when v_lead is not null then 'lead' else 'contact' end,
                                              coalesce(v_deal, v_lead, v_contact)), false)) then
      return jsonb_build_object('refused', 'attachment_changed');
    end if;
    -- PRM-03 (follow-up): nor past the person's custom role (view) or a sales process rule that hides the deal
    if not app.user_role_scope_covers(v_org.id, v_sender,
                                      case when v_deal is not null then 'deal' when v_lead is not null then 'lead' else 'contact' end,
                                      'view', v_file_owner, v_file_team, null)
       or (v_deal is not null and app.user_pipeline_hidden(v_org.id, v_sender, v_file_pipeline)) then
      return jsonb_build_object('refused', 'attachment_changed');
    end if;
  end if;
  if cardinality(v_files) > 0 then
    select count(*), coalesce(sum(f.size_bytes), 0),
           coalesce(jsonb_agg(jsonb_build_object('bucket', 'record-files', 'path', f.storage_path, 'name', f.name,
                                                 'type', f.mime_type) order by f.created_at, f.id), '[]'::jsonb)
      into v_found, v_bytes, v_attachments
      from public.files f
     where f.organization_id = v_org.id and f.id = any (v_files)
       and f.unconfirmed_since is null
       and case when v_deal is not null then f.deal_id = v_deal
                when v_lead is not null then f.lead_id = v_lead
                else f.contact_id = v_contact end
       -- a file on a private note is its author's and the admins' (REC-07), judged for the person who sent it
       and (f.activity_id is null or exists (
             select 1 from public.activities a
              where a.organization_id = f.organization_id and a.id = f.activity_id
                and (not a.is_private or a.created_by = v_sender or v_sender_admin)));
    if v_found <> cardinality(v_files) then
      return jsonb_build_object('refused', 'attachment_changed');
    end if;
  end if;
  if cardinality(v_library) > 0 then
    -- (197) ב: the current file (newest confirmed) of an active file item valid today in the business's zone
    select count(*), coalesce(sum(f.size_bytes), 0),
           v_attachments || coalesce(jsonb_agg(jsonb_build_object('bucket', 'record-files', 'path', f.storage_path,
                                                                  'name', f.name, 'type', f.mime_type)
                                               order by f.created_at, f.id), '[]'::jsonb)
      into v_found, v_more, v_attachments
      from public.files f
      join public.library_items i on i.organization_id = f.organization_id and i.id = f.library_item_id
     where f.organization_id = v_org.id and f.id = any (v_library)
       and f.unconfirmed_since is null
       and i.kind = 'file' and i.is_active
       and (i.valid_from is null or i.valid_from <= v_today)
       and (i.valid_until is null or i.valid_until >= v_today)
       and not exists (
             select 1 from public.files n
              where n.organization_id = f.organization_id and n.library_item_id = f.library_item_id
                and n.unconfirmed_since is null and (n.created_at, n.id) > (f.created_at, f.id));
    if v_found <> cardinality(v_library) then
      return jsonb_build_object('refused', 'attachment_changed');
    end if;
    v_bytes := v_bytes + v_more;
  end if;
  if v_bytes > app.record_email_max_bytes() then
    return jsonb_build_object('refused', 'attachments_too_large');
  end if;

  select * into v_settings from public.org_document_settings s where s.organization_id = v_org.id;
  -- every field is "given": a field without a value refuses below, an optional part without one disappears
  select jsonb_object_agg(f, null) into v_values from unnest(app.message_merge_fields()) f;
  v_values := v_values || jsonb_build_object(
    'שם פרטי', nullif(v_first, ''),
    'שם מלא', nullif(btrim(coalesce(v_full, '')), ''),
    'שם העסק', v_org.name,
    'טלפון העסק', coalesce(nullif(btrim(coalesce(v_settings.phone, '')), ''), nullif(btrim(coalesce(v_org.phone, '')), '')),
    'כתובת העסק', nullif(concat_ws(', ', nullif(btrim(coalesce(v_settings.address_line, '')), ''),
                                        nullif(btrim(coalesce(v_settings.city, '')), '')), ''));

  -- ---- each type's own conditions (app.sms_compose_core's, on the email address) ----
  if v_type = 'meeting_reminder' then
    -- CAL-12
    select * into v_mrow from app.meeting_customer_messages r
     where r.job_id = v_job.id and r.organization_id = v_org.id;
    if v_mrow.meeting_id is null or (v_job.payload ->> 'meeting_id') is distinct from v_mrow.meeting_id::text then
      return jsonb_build_object('refused', 'unsupported');
    end if;
    select * into v_meeting from public.meetings m
     where m.organization_id = v_org.id and m.id = v_mrow.meeting_id for key share;
    -- the meeting's customer as CAL-12 picks it: its live contact, else its live lead
    select mt.contact_id, mt.lead_id into v_doc_contact, v_deal_contact
      from (select c.id as contact_id, null::uuid as lead_id from public.contacts c
             where c.organization_id = v_org.id and c.id = v_meeting.contact_id and c.deleted_at is null
            union all
            select null, l.id from public.leads l
             where l.organization_id = v_org.id and l.id = v_meeting.lead_id and l.deleted_at is null
               and not exists (select 1 from public.contacts c where c.organization_id = v_org.id
                                  and c.id = v_meeting.contact_id and c.deleted_at is null)) mt;
    if v_mrow.outcome <> 'queued' or v_meeting.id is null or v_meeting.status <> 'planned' or v_meeting.is_block
       or v_meeting.starts_at <> v_mrow.starts_at or v_meeting.starts_at <= now()
       or v_doc_contact is distinct from v_contact or v_deal_contact is distinct from v_lead then
      return jsonb_build_object('refused', 'meeting_changed');
    end if;
    select case v_mrow.kind when 'day' then s.meeting_remind_day when 'hour' then s.meeting_remind_hour else s.meeting_confirm end
      into v_on from public.org_message_settings s where s.organization_id = v_org.id;
    if not coalesce(app.org_has_feature(v_org.id, 'meeting_reminders'), false) or not coalesce(v_on, false) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    v_rep := coalesce(v_meeting.owner_id, v_rep);
    v_values := v_values || jsonb_build_object(
      'תאריך', app.sms_hebrew_date((v_meeting.starts_at at time zone v_zone)::date, true),
      'שעה', to_char(v_meeting.starts_at at time zone v_zone, 'HH24:MI'),
      'מיקום', nullif(btrim(coalesce(v_meeting.location, '')), ''));
    v_links := jsonb_build_object('קישור', '/f/book/manage/');
  elsif v_type = 'requested_document' and v_job.payload ? 'quote_id' then
    -- QUO-18: the quote, re-read in the job's business; the one rule decides (app.quote_message_refusal)
    select * into v_quote from public.quotes q
     where q.organization_id = v_org.id and q.id::text = (v_job.payload ->> 'quote_id') for key share;
    v_problem := app.quote_message_refusal(v_job, v_quote, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    -- a message no person sent answers to the quote's owner while an active member who is not a viewer
    if v_sender is null then
      v_quote_system := true;
      v_rep := v_quote.owner_id;
      if v_quote.owner_id is not null and exists (select 1 from public.memberships ms
                                                   where ms.organization_id = v_org.id and ms.user_id = v_quote.owner_id
                                                     and ms.status = 'active' and ms.role <> 'viewer') then
        select nullif(btrim(coalesce(u.email, '')), '') into v_reply from auth.users u where u.id = v_quote.owner_id;
        if not coalesce(app.email_address_ok(v_reply), false) then
          v_reply := null;
        end if;
      end if;
    end if;
    v_values := v_values || jsonb_build_object(
      'מסמך', btrim('הצעת מחיר ' || coalesce(v_quote.number_display, '')),
      'תוקף', app.sms_hebrew_date(v_quote.valid_until, false));
    v_links := jsonb_build_object('קישור להצעה', '/f/quote/');
  elsif v_type = 'consent_confirm' then
    -- CAP-07 double opt-in: the confirmation of an awaiting public-form consent; the one rule decides
    -- (app.consent_confirmation_refusal over app.consent_confirmation_ok), the link is a CNS-10 token minted last
    v_problem := app.consent_confirmation_refusal(v_org.id, v_job, v_lead, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    v_links := jsonb_build_object('קישור לאישור', '/f/prefs/');
  elsif v_type = 'booking_deposit' then
    -- CAL-16 follow-up (owner (960) ב): the reminder of a booking's unpaid deposit, an hour before the booking is cancelled; the
    -- one rule decides (app.booking_deposit_refusal), and the payment page is only the provider's stored https page
    v_problem := app.booking_deposit_refusal(v_org.id, v_job, v_lead, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    select m.* into v_meeting from public.meetings m
      join app.booking_deposit_holds h on h.organization_id = m.organization_id and h.meeting_id = m.id
     where h.organization_id = v_org.id and h.id::text = (v_job.payload ->> 'booking_deposit_id');
    select l.hosted_url, l.amount_agorot into v_deposit_url, v_deposit_amount from public.payment_links l
     where l.organization_id = v_org.id and l.id = v_meeting.deposit_link_id;
    v_rep := coalesce(v_meeting.owner_id, v_rep);
    v_values := v_values || jsonb_build_object(
      'תאריך', app.sms_hebrew_date((v_meeting.starts_at at time zone v_zone)::date, true),
      'שעה', to_char(v_meeting.starts_at at time zone v_zone, 'HH24:MI'),
      'סכום', app.sms_amount_text(v_deposit_amount),
      'קישור לתשלום', v_deposit_url);
  elsif v_type = 'requested_document' and v_job.payload ? 'document_id' then
    -- DOC-15 part 3: the accounting document, re-read in the job's business; the one rule decides (app.document_message_refusal)
    select * into v_ldoc from public.accounting_documents d
     where d.organization_id = v_org.id and d.id::text = (v_job.payload ->> 'document_id') for key share;
    v_problem := app.document_message_refusal(v_job, v_ldoc, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    -- an automatic email (no person): {שם הנציג} is the contact's owner while an active member who is not a viewer, else the
    -- business's name; no reply-to
    if v_sender is null then
      v_doc_system := true;
      v_rep := v_owner;
    end if;
    v_values := v_values || jsonb_build_object(
      'מסמך', btrim(app.document_type_label(v_ldoc.doc_type) || coalesce(' ' || v_ldoc.number, '')));
    v_links := jsonb_build_object('קישור למסמך', '/f/doc/');
  elsif v_type = 'requested_document' and v_job.payload ? 'signature_document_id' then
    -- SGN-03
    select * into v_doc from public.signature_documents d
     where d.organization_id = v_org.id and d.id::text = (v_job.payload ->> 'signature_document_id') for key share;
    if v_doc.id is not null and v_doc.deal_id is not null and v_doc.lead_id is null and v_doc.contact_id is null then
      select dl.contact_id into v_doc_contact from public.deals dl
       where dl.organization_id = v_org.id and dl.id = v_doc.deal_id and dl.deleted_at is null;
    else
      v_doc_contact := v_doc.contact_id;
    end if;
    if v_doc.id is null or v_doc.status not in ('sent', 'viewed') or v_doc.expired_at is not null or v_doc.erased_at is not null
       or v_doc.text_erased_at is not null or v_doc.expires_at is null or v_doc.expires_at <= now()
       or (v_lead is not null and v_doc.lead_id is distinct from v_lead)
       or (v_contact is not null and v_doc_contact is distinct from v_contact)
       or not exists (select 1 from app.signature_customer_reminders r
                       where r.organization_id = v_org.id and r.document_id = v_doc.id and r.job_id = v_job.id) then
      return jsonb_build_object('refused', 'document_changed');
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'signatures'), false)
       or not coalesce(v_settings.signature_customer_reminder, true) then
      return jsonb_build_object('refused', 'reminder_off');
    end if;
    v_values := v_values || jsonb_build_object(
      'שם המסמך', nullif(btrim(coalesce(v_doc.title, '')), ''),
      'תאריך', app.sms_hebrew_date((v_doc.expires_at at time zone v_zone)::date, false));
    v_links := jsonb_build_object('קישור', '/f/sign/');
  elsif v_type = 'collection' and v_job.payload ? 'recurring_charge_id' then
    -- SUB-08, owner (789) ב: the card-update notice after a failed automatic charge; the one rule decides
    -- (app.recurring_card_update_refusal), and the link is only the provider's stored page (app.recurring_card_update_url)
    v_problem := app.recurring_card_update_refusal(v_org.id, v_job, v_contact);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    if v_template.notice_kind is distinct from 'recurring_card_update' then
      return jsonb_build_object('refused', 'template_changed');
    end if;
    v_card_url := app.recurring_card_update_url(v_org.id, (v_job.payload ->> 'recurring_charge_id')::uuid);
    if v_card_url is null then
      return jsonb_build_object('refused', 'page_gone');
    end if;
    select r.amount_agorot into v_card_amount from public.recurring_charges r
     where r.organization_id = v_org.id and r.id = (v_job.payload ->> 'recurring_charge_id')::uuid;
    v_values := v_values || jsonb_build_object(
      'סכום', app.sms_amount_text(v_card_amount),
      'קישור לעדכון כרטיס', v_card_url);
  elsif v_type = 'collection' and v_job.payload ? 'collection_document_id' then
    -- COL-07
    select r.offset_days into v_offset from app.collection_reminders_sent r
     where r.organization_id = v_org.id and r.customer_job_id = v_job.id
       and r.document_id::text = (v_job.payload ->> 'collection_document_id');
    if not found then
      return jsonb_build_object('refused', 'document_changed');
    end if;
    v_problem := app.collection_customer_refusal(v_org.id, (v_job.payload ->> 'collection_document_id')::uuid, v_contact, v_offset);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    select * into v_adoc from public.accounting_documents d
     where d.organization_id = v_org.id and d.id = (v_job.payload ->> 'collection_document_id')::uuid;
    v_values := v_values || jsonb_build_object(
      'מסמך', btrim(app.document_type_label(v_adoc.doc_type) || coalesce(' ' || v_adoc.number, '')),
      'סכום', app.sms_amount_text(app.document_balance(v_org.id, v_adoc.id)),
      'מועד תשלום', app.sms_hebrew_date(v_adoc.due_date, false));
  elsif v_type = 'punch_card_notice' then
    -- PKG-03 / PKG-06
    select * into v_card from public.punch_cards c
     where c.organization_id = v_org.id and c.id::text = (v_job.payload ->> 'punch_card_id');
    if v_card.id is null or v_card.status <> 'active' or v_contact is null
       or (v_card.contact_id is distinct from v_contact and v_card.payer_contact_id is distinct from v_contact) then
      return jsonb_build_object('refused', 'card_changed');
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'punch_cards'), false) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    if not coalesce((select s.customer_messages from public.punch_card_alert_settings s where s.organization_id = v_org.id), false) then
      return jsonb_build_object('refused', 'messages_off');
    end if;
    select v_card.entries_total - count(*)::integer into v_left from public.punch_card_uses u
     where u.organization_id = v_org.id and u.card_id = v_card.id and u.returned_at is null;
    v_values := v_values || jsonb_build_object(
      'שם הכרטיסייה', v_card.name,
      'כניסות', app.punch_card_entries_text(v_left),
      'תאריך', app.sms_hebrew_date(v_card.expires_on, false));
  elsif v_type = 'instant_reply' then
    -- SPD-04: the record's email still the one typed in the submission
    select * into v_submission from public.form_submissions s
     where s.organization_id = v_org.id and s.id::text = (v_job.payload ->> 'form_submission_id') and s.status <> 'spam';
    if v_submission.id is null
       or not exists (select 1 from app.instant_replies r
                       where r.organization_id = v_org.id and r.submission_id = v_submission.id and r.job_id = v_job.id) then
      return jsonb_build_object('refused', 'unsupported');
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'instant_reply'), false)
       or not exists (select 1 from public.forms f
                       where f.organization_id = v_org.id and f.id = v_submission.form_id and f.kind = 'form' and f.instant_reply) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    if nullif(lower(btrim(coalesce(v_submission.payload ->> 'email', ''))), '') is distinct from lower(v_address) then
      return jsonb_build_object('refused', 'address_changed');
    end if;
    if not (v_job.payload ? 'event_at') then
      return jsonb_build_object('refused', 'unsupported');
    end if;
    v_values := v_values || jsonb_build_object('שעה', to_char((v_job.payload ->> 'event_at')::timestamptz at time zone v_zone, 'HH24:MI'));
  elsif v_type = 'review_request' then
    -- RET-02: the person and the request from the request's own row
    select * into v_review from app.review_requests r
     where r.organization_id = v_org.id and r.id::text = (v_job.payload ->> 'review_request_id');
    if v_review.id is null or v_review.job_id is distinct from v_job.id
       or v_review.lead_id is distinct from v_lead or v_review.contact_id is distinct from v_contact then
      return jsonb_build_object('refused', 'request_changed');
    end if;
    select * into v_rsettings from public.review_request_settings s where s.organization_id = v_org.id;
    if not coalesce(app.org_has_feature(v_org.id, 'review_requests'), false) or not coalesce(v_rsettings.enabled, false) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    if coalesce(app.qr_external_off(v_org.id), true) then
      return jsonb_build_object('refused', 'link_blocked');
    end if;
    if not coalesce(app.review_url_ok(v_rsettings.review_url), false) then
      return jsonb_build_object('refused', 'link_invalid');
    end if;
    v_values := v_values || jsonb_build_object('קישור לביקורת', v_rsettings.review_url);
  elsif v_type = 'nps_survey' then
    -- RET-03 follow-up (owner (977) א): the NPS survey (marketing: the envelope and the unsubscribe link come below); the one
    -- rule decides (app.nps_survey_refusal), the answer page's link is minted last
    v_problem := app.nps_survey_refusal(v_org.id, v_job, v_lead, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    v_links := jsonb_build_object('קישור לסקר', '/f/nps/');
  elsif v_type not in ('marketing', 'requested_document', 'collection') then
    return jsonb_build_object('refused', 'unsupported');
  end if;

  v_values := v_values || jsonb_build_object('שם הנציג',
    coalesce((select nullif(btrim(coalesce(p.full_name, '')), '') from public.profiles p
                join public.memberships ms on ms.user_id = p.id and ms.organization_id = v_org.id and ms.status = 'active'
               -- EML-02 (15 November 2026): an automation's rep is an active member who is not a viewer; QUO-18: so is the
               -- quote's owner on a message no person sent
               where p.id = v_rep and (not (v_job.payload ? 'automation_id' or v_quote_system or v_doc_system) or ms.role <> 'viewer')),
             -- QUO-18: a message no person sent, whose owner is not such a member, is signed with the business's name
             case when v_quote_system or v_doc_system then v_org.name end));

  -- HEB-07: an English template gets the values the system writes in words in English (dates, entries, document names)
  if v_template.locale = 'en' then
    v_values := app.message_values_english(v_values);
  end if;

  -- marketing types: the envelope and the unsubscribe link (CNS-07: no type = marketing)
  v_subject := coalesce(v_template.subject, '');
  v_body := v_template.body;
  -- EML-06: the signature's place, after the template's text and before the marketing envelope's lines; filled after
  -- the merge fields, so nothing the person typed is read as a field or a block
  if v_signature is not null then
    v_body := regexp_replace(v_body, '[[:space:]]+$', '') || E'\n\n' || v_sig_mark;
  end if;
  if not (v_type = any (app.service_message_types())) then
    -- HEB-07, owner (684) ב: the envelope in the CUSTOMER's language (app.customer_locale), whatever the template's
    v_subject := case when app.customer_locale(v_org.id, v_contact, v_lead) = 'en' then app.email_marketing_subject_en(v_subject) else app.email_marketing_subject(v_subject) end;
    v_body := case when app.customer_locale(v_org.id, v_contact, v_lead) = 'en' then app.email_marketing_body_en(v_body) else app.email_marketing_body(v_body) end;
    v_links := v_links || jsonb_build_object('קישור הסרה', '/f/unsub/');
  end if;
  -- only the links the subject or the body holds
  select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) into v_links
    from jsonb_each_text(v_links) as e(k, v) where strpos(v_body || v_subject, '{' || k || '}') > 0;
  if v_links <> '{}'::jsonb and v_site is null then
    return jsonb_build_object('refused', 'site_url');
  end if;

  -- judged with placeholders of the tokens' exact length before anything is minted
  v_unsigned := app.sms_fill(v_body, v_values || (select coalesce(jsonb_object_agg(k, v_site || v || v_placeholder), '{}'::jsonb)
                                                 from jsonb_each_text(v_links) as e(k, v)), v_gender);
  v_text := replace(v_unsigned, v_sig_mark, coalesce(v_signature, ''));
  v_subject_out := app.sms_fill(v_subject, v_values || (select coalesce(jsonb_object_agg(k, v_site || v || v_placeholder), '{}'::jsonb)
                                                          from jsonb_each_text(v_links) as e(k, v)), v_gender);
  if app.sms_unfilled_in(v_body, v_values || (select coalesce(jsonb_object_agg(k, 'x'), '{}'::jsonb)
                                                from jsonb_each_text(v_links) as e(k, v)), v_gender)
     or app.sms_unfilled_in(v_subject, v_values || (select coalesce(jsonb_object_agg(k, 'x'), '{}'::jsonb)
                                                      from jsonb_each_text(v_links) as e(k, v)), v_gender) then
    return jsonb_build_object('refused', 'unfilled_field');
  end if;
  v_problem := app.message_filled_problem('email', v_type, v_subject_out, v_text);
  -- EML-06: too long only because of the person's signature: named so (the person can shorten it)
  if v_problem = 'too_long' and v_signature is not null
     and app.message_filled_problem('email', v_type, v_subject_out, regexp_replace(replace(v_unsigned, v_sig_mark, ''), '[[:space:]]+$', '')) is null then
    v_problem := 'signature_too_long';
  end if;
  if v_problem is not null then
    return jsonb_build_object('refused', v_problem);
  end if;
  if v_subject_out ~ '[[:cntrl:]]' or btrim(v_subject_out) = '' then
    return jsonb_build_object('refused', 'bad_subject');
  end if;
  if char_length(v_subject_out) > 255 then
    return jsonb_build_object('refused', 'subject_too_long');
  end if;

  -- the links, last
  if v_links ? 'קישור' then
    if v_type = 'meeting_reminder' then
      v_answer := public.meeting_reminder_link(v_job.id, p_lease);
      if v_answer ? 'refused' then
        return jsonb_build_object('refused', v_answer ->> 'refused');
      end if;
      v_link_token := v_answer ->> 'token';
    else
      v_link_token := app.signature_link_issue(v_doc);
    end if;
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור', v_site || (v_links ->> 'קישור') || v_link_token);
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור') || v_link_token);
  end if;
  if v_links ? 'קישור להצעה' then
    -- QUO-18: a new customer link for this message (since 021285 added beside the quote's earlier links)
    v_link_token := app.quote_message_link_issue(v_quote, v_sender, v_job.id);
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור להצעה', v_site || (v_links ->> 'קישור להצעה') || v_link_token);
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור להצעה') || v_link_token);
  end if;
  if v_links ? 'קישור למסמך' then
    -- DOC-15 part 3: one more live link of the document (021338); a link sent earlier keeps working
    v_link_token := app.document_message_link_issue(v_ldoc, v_sender, v_job.id);
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור למסמך', v_site || (v_links ->> 'קישור למסמך') || v_link_token);
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור למסמך') || v_link_token);
  end if;
  if v_links ? 'קישור לאישור' then
    -- CAP-07 double opt-in: the confirmation link (a CNS-10 token of the awaiting entry's record and consent channel)
    v_link_token := app.consent_confirmation_link_issue(v_org.id, v_job.id);
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור לאישור', v_site || (v_links ->> 'קישור לאישור') || v_link_token);
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור לאישור') || v_link_token);
  end if;
  if v_links ? 'קישור לסקר' then
    -- RET-03 follow-up: the survey's answer page (a new token for this lease; the request keeps only its SHA-256)
    v_link_token := app.nps_survey_link_issue(v_org.id, v_job.id);
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור לסקר', v_site || (v_links ->> 'קישור לסקר') || v_link_token);
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור לסקר') || v_link_token);
  end if;
  if v_links ? 'קישור הסרה' then
    v_answer := public.consent_preference_link_for_job(v_job.id, p_lease);
    if v_answer ? 'refused' then
      return jsonb_build_object('refused', v_answer ->> 'refused');
    end if;
    v_link_token := v_answer ->> 'token';
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור הסרה', v_site || (v_links ->> 'קישור הסרה') || v_link_token);
    -- RFC 8058: the one-click POST address for the List-Unsubscribe headers (the same token)
    v_unsubscribe_url := v_site || '/api/forms/unsub/' || v_link_token;
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור הסרה') || v_link_token);
  end if;
  -- RET-02: the stored review link, when the text holds it
  if v_type = 'review_request' and strpos(v_body || v_subject, '{קישור לביקורת}') > 0
     and v_rsettings.review_url like 'https://%' then
    v_link_urls := v_link_urls || to_jsonb(v_rsettings.review_url);
  end if;
  -- SUB-08, owner (789) ב: the provider's stored card page, when the text holds it
  if v_card_url is not null and strpos(v_body || v_subject, '{קישור לעדכון כרטיס}') > 0 then
    v_link_urls := v_link_urls || to_jsonb(v_card_url);
  end if;
  -- CAL-16 follow-up (owner (960) ב): the provider's stored payment page, when the text holds it
  if v_deposit_url is not null and strpos(v_body || v_subject, '{קישור לתשלום}') > 0 then
    v_link_urls := v_link_urls || to_jsonb(v_deposit_url);
  end if;
  v_text := replace(app.sms_fill(v_body, v_values, v_gender), v_sig_mark, coalesce(v_signature, ''));
  v_subject_out := app.sms_fill(v_subject, v_values, v_gender);
  if app.sms_unfilled_in(v_body, v_values, v_gender) or app.sms_unfilled_in(v_subject, v_values, v_gender)
     or app.message_filled_problem('email', v_type, v_subject_out, v_text) is not null
     or v_subject_out ~ '[[:cntrl:]]' or char_length(v_subject_out) > 255 then
    return jsonb_build_object('refused', 'changed');
  end if;

  return jsonb_build_object('to', v_address, 'from_name', v_org.name, 'subject', v_subject_out, 'text', v_text,
                            'reply_to', v_reply, 'list_unsubscribe', v_unsubscribe_url,
                            'links', (select coalesce(jsonb_agg(distinct u), '[]'::jsonb)
                                        from jsonb_array_elements_text(v_link_urls) u
                                       -- delta review (2): only a plain https URL (no space, quote or angle bracket)
                                       where u ~ '^https://[^[:space:]<>"'']+$'),
                            'attachments', v_attachments,
                            -- FLD-04 / DSN-17: the business's own logo and colour, display only
                            'logo_path', case when v_org.logo_path ~ ('^' || v_org.id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                                              then v_org.logo_path end,
                            'brand_color', case when v_org.brand_color ~ '^#[0-9a-f]{6}$' then v_org.brand_color end);
end;
$function$;
revoke all on function app.email_compose_core(uuid, uuid, text) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app.sms_compose_core(p_job uuid, p_lease uuid, p_site_url text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_job app.jobs;
  v_org public.organizations;
  v_settings public.org_document_settings;
  v_type text;
  v_zone text;
  v_site text;
  v_lead uuid;
  v_contact uuid;
  v_phone text;
  v_first text;
  v_full text;
  v_gender text;
  v_owner uuid;
  v_rep uuid;
  v_template public.message_templates;
  v_problem text;
  v_values jsonb;
  v_body text;
  v_text text;
  v_links jsonb := '{}'::jsonb;
  v_link_token text;
  v_answer jsonb;
  v_placeholder constant text := repeat('x', 64);
  v_meeting public.meetings;
  v_mrow app.meeting_customer_messages;
  v_doc public.signature_documents;
  v_doc_contact uuid;
  -- SUB-08, owner (789) ב: the provider's stored card page and the failed charge's amount
  v_card_url text;
  v_card_amount bigint;
  -- CAL-16 follow-up (owner (960) ב): the unpaid deposit's payment page and amount
  v_deposit_url text;
  v_deposit_amount bigint;
  v_adoc public.accounting_documents;
  v_offset integer;
  v_card public.punch_cards;
  v_left integer;
  v_submission public.form_submissions;
  v_review app.review_requests;
  v_rsettings public.review_request_settings;
  v_deal_contact uuid;
  v_on boolean;
  v_raw_phone text;
  v_quote public.quotes;
  v_quote_system boolean := false;
  -- DOC-15 (owner (453) ב): the accounting document of an automatic document SMS
  v_ldoc public.accounting_documents;
begin
  -- final review (3): FOR UPDATE, since the composer writes the row (composed_lease, sms_counted_on)
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now()
     or v_job.send_checked_lease is distinct from p_lease
     -- delta review (4): only a job the send check counted, and once per lease
     or not v_job.usage_counted or v_job.composed_lease is not distinct from p_lease then
    return jsonb_build_object('refused', 'stale');
  end if;
  update app.jobs j
     set composed_lease = p_lease,
         sms_counted_on = coalesce(j.sms_counted_on,
                                   (select (now() at time zone app.intake_zone(o.timezone))::date
                                      from public.organizations o where o.id = j.organization_id))
   where j.id = p_job;
  if (v_job.payload ->> 'channel') is distinct from 'sms' then
    return jsonb_build_object('refused', 'not_sms');
  end if;
  v_type := coalesce(v_job.payload ->> 'message_type', 'marketing');
  select * into v_org from public.organizations o where o.id = v_job.organization_id and o.deleted_at is null;
  -- RVW-105, owner (399) א: a business in ADM-03's deletion wait is not writable, but its message waits ('paused', which the
  -- worker tries again and which gives the count back), as during HEB-09's pause
  if v_org.id is not null and coalesce(app.org_deletion_waiting(v_org.id), false) then
    return jsonb_build_object('refused', 'paused');
  end if;
  if v_org.id is null or not coalesce(app.org_writable(v_org.id), false) then
    return jsonb_build_object('refused', 'not_writable');
  end if;
  if coalesce(app.customer_sending_paused(v_org.id), true) then
    return jsonb_build_object('refused', 'paused');
  end if;
  v_zone := app.intake_zone(v_org.timezone);
  v_site := case when p_site_url ~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?$'
                   or p_site_url ~ '^http://(localhost|127[.]0[.]0[.]1)(:[0-9]{1,5})?$'
                 then p_site_url end;

  -- SMS-01b: the code that verifies the business's own sender number
  if v_job.payload ? 'sender_check_id' then
    if v_type <> 'verification_code' then
      return jsonb_build_object('refused', 'unsupported');
    end if;
    v_answer := public.sms_sender_code_issue(v_job.id, p_lease);
    if v_answer ? 'refused' then
      return jsonb_build_object('refused', v_answer ->> 'refused');
    end if;
    v_phone := app.normalize_phone(v_answer ->> 'phone');
    if v_phone is null then
      return jsonb_build_object('refused', 'no_phone');
    end if;
    -- review (1): the number job_message_may_send judged (the check's phone), and the service rule on it again
    select k.phone into v_raw_phone from app.sms_sender_checks k
     where k.organization_id = v_org.id and k.id::text = (v_job.payload ->> 'sender_check_id');
    if app.normalize_phone(v_raw_phone) is distinct from v_phone then
      return jsonb_build_object('refused', 'address_changed');
    end if;
    v_on := app.consent_service_blocked(v_org.id, 'sms', v_phone);
    if v_on is null then
      return jsonb_build_object('refused', 'consent_unknown');
    elsif v_on then
      return jsonb_build_object('refused', 'consent_blocked');
    end if;
    -- the number is not verified yet: the platform's default sender
    return jsonb_build_object('to', v_phone, 'sender', null, 'text', app.sms_sender_code_text(v_answer ->> 'code'));
  end if;
  if v_type = 'verification_code' then
    return jsonb_build_object('refused', 'unsupported');
  end if;

  -- the record the message is for, live, with its CURRENT phone
  v_lead := case when (v_job.payload ->> 'lead_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                 then (v_job.payload ->> 'lead_id')::uuid end;
  v_contact := case when (v_job.payload ->> 'contact_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    then (v_job.payload ->> 'contact_id')::uuid end;
  if num_nonnulls(v_lead, v_contact) <> 1 then
    return jsonb_build_object('refused', 'no_customer');
  end if;
  if v_lead is not null then
    select l.phone_e164, l.phone, split_part(btrim(coalesce(l.full_name, '')), ' ', 1), l.full_name, l.gender, l.owner_id
      into v_phone, v_raw_phone, v_first, v_full, v_gender, v_owner
      from public.leads l where l.organization_id = v_org.id and l.id = v_lead and l.deleted_at is null for key share;
  else
    select c.phone_e164, coalesce(nullif(btrim(coalesce(c.first_name, '')), ''), split_part(btrim(coalesce(c.full_name, '')), ' ', 1)),
           c.full_name, c.gender, c.owner_id, c.phone
      into v_phone, v_first, v_full, v_gender, v_owner, v_raw_phone
      from public.contacts c where c.organization_id = v_org.id and c.id = v_contact and c.deleted_at is null for key share;
  end if;
  if not found then
    return jsonb_build_object('refused', 'record_gone');
  end if;
  if nullif(btrim(coalesce(v_phone, '')), '') is null then
    return jsonb_build_object('refused', 'no_phone');
  end if;
  -- review (1): the number returned is the one job_message_may_send judged (the record's typed phone, normalized), and the
  -- consent rule of the message's type is judged again here on it (cannot check = refused, as the send check)
  if app.normalize_phone(v_raw_phone) is distinct from v_phone then
    return jsonb_build_object('refused', 'address_changed');
  end if;
  if v_type = any (app.service_message_types()) then
    v_on := app.consent_service_blocked(v_org.id, 'sms', v_phone);
    if v_on is null then
      return jsonb_build_object('refused', 'consent_unknown');
    elsif v_on then
      return jsonb_build_object('refused', 'consent_blocked');
    end if;
  else
    v_on := app.consent_suppressed(v_org.id, 'sms', v_phone);
    if v_on is null then
      return jsonb_build_object('refused', 'consent_unknown');
    elsif v_on then
      return jsonb_build_object('refused', 'consent_suppressed');
    elsif app.consent_granted(v_org.id, 'sms', v_phone) is not true then
      return jsonb_build_object('refused', 'consent_missing');
    end if;
  end if;
  -- a message sent from a deal goes to the deal's contact: still the deal's contact, the deal still live
  if v_job.payload ? 'deal_id' then
    select dl.contact_id into v_deal_contact from public.deals dl
     where dl.organization_id = v_org.id and dl.id::text = (v_job.payload ->> 'deal_id') and dl.deleted_at is null;
    if v_deal_contact is null or v_deal_contact is distinct from v_contact then
      return jsonb_build_object('refused', 'customer_changed');
    end if;
  end if;

  -- the template: still there, an SMS template of the job's type, sendable now
  select * into v_template from public.message_templates t
   where t.organization_id = v_org.id and t.id::text = (v_job.payload ->> 'template_id');
  if v_template.id is null then
    return jsonb_build_object('refused', 'not_found');
  end if;
  if v_template.channel <> 'sms' or v_template.message_type <> v_type then
    return jsonb_build_object('refused', 'template_changed');
  end if;
  v_problem := app.message_template_sendable(v_org.id, v_template.id);
  if v_problem is not null then
    return jsonb_build_object('refused', v_problem);
  end if;

  select * into v_settings from public.org_document_settings s where s.organization_id = v_org.id;
  -- EML-02 (15 November 2026): {שם הנציג} is the person who sent it from the card; for an automation's SMS (button runs too)
  -- the record's owner, a deal's SMS the deal's owner (the email's rule, owner (8) ב), not a viewer (below)
  v_rep := case when (v_job.payload ->> 'sent_by_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                then (v_job.payload ->> 'sent_by_user_id')::uuid
                when v_job.payload ? 'automation_id' and v_job.payload ? 'deal_id'
                then (select dl.owner_id from public.deals dl
                       where dl.organization_id = v_org.id and dl.id::text = (v_job.payload ->> 'deal_id'))
                else v_owner end;
  -- every field is "given": a field without a value refuses below, an optional part without one disappears
  select jsonb_object_agg(f, null) into v_values from unnest(app.message_merge_fields()) f;
  v_values := v_values || jsonb_build_object(
    'שם פרטי', nullif(v_first, ''),
    'שם מלא', nullif(btrim(coalesce(v_full, '')), ''),
    'שם העסק', v_org.name,
    'טלפון העסק', coalesce(nullif(btrim(coalesce(v_settings.phone, '')), ''), nullif(btrim(coalesce(v_org.phone, '')), '')),
    'כתובת העסק', nullif(concat_ws(', ', nullif(btrim(coalesce(v_settings.address_line, '')), ''),
                                        nullif(btrim(coalesce(v_settings.city, '')), '')), ''));

  -- ---- each type's own conditions ----
  if v_type = 'meeting_reminder' then
    -- CAL-12
    select * into v_mrow from app.meeting_customer_messages r
     where r.job_id = v_job.id and r.organization_id = v_org.id;
    if v_mrow.meeting_id is null or (v_job.payload ->> 'meeting_id') is distinct from v_mrow.meeting_id::text then
      return jsonb_build_object('refused', 'unsupported');
    end if;
    select * into v_meeting from public.meetings m
     where m.organization_id = v_org.id and m.id = v_mrow.meeting_id for key share;
    -- the meeting's customer as CAL-12 picks it: its live contact, else its live lead (meeting_reminder_link's rule)
    select mt.contact_id, mt.lead_id into v_doc_contact, v_deal_contact
      from (select c.id as contact_id, null::uuid as lead_id from public.contacts c
             where c.organization_id = v_org.id and c.id = v_meeting.contact_id and c.deleted_at is null
            union all
            select null, l.id from public.leads l
             where l.organization_id = v_org.id and l.id = v_meeting.lead_id and l.deleted_at is null
               and not exists (select 1 from public.contacts c where c.organization_id = v_org.id
                                  and c.id = v_meeting.contact_id and c.deleted_at is null)) mt;
    if v_mrow.outcome <> 'queued' or v_meeting.id is null or v_meeting.status <> 'planned' or v_meeting.is_block
       or v_meeting.starts_at <> v_mrow.starts_at or v_meeting.starts_at <= now()
       or v_doc_contact is distinct from v_contact or v_deal_contact is distinct from v_lead then
      return jsonb_build_object('refused', 'meeting_changed');
    end if;
    select case v_mrow.kind when 'day' then s.meeting_remind_day when 'hour' then s.meeting_remind_hour else s.meeting_confirm end
      into v_on from public.org_message_settings s where s.organization_id = v_org.id;
    if not coalesce(app.org_has_feature(v_org.id, 'meeting_reminders'), false) or not coalesce(v_on, false) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    v_rep := coalesce(v_meeting.owner_id, v_rep);
    v_values := v_values || jsonb_build_object(
      'תאריך', app.sms_hebrew_date((v_meeting.starts_at at time zone v_zone)::date, true),
      'שעה', to_char(v_meeting.starts_at at time zone v_zone, 'HH24:MI'),
      'מיקום', nullif(btrim(coalesce(v_meeting.location, '')), ''));
    v_links := jsonb_build_object('קישור', '/f/book/manage/');
  elsif v_type = 'requested_document' and v_job.payload ? 'quote_id' then
    -- QUO-18: the quote, re-read in the job's business; the one rule decides (app.quote_message_refusal)
    select * into v_quote from public.quotes q
     where q.organization_id = v_org.id and q.id::text = (v_job.payload ->> 'quote_id') for key share;
    v_problem := app.quote_message_refusal(v_job, v_quote, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    -- a message no person sent: {שם הנציג} is the quote's owner
    if not (v_job.payload ? 'sent_by_user_id') then
      v_quote_system := true;
      v_rep := v_quote.owner_id;
    end if;
    v_values := v_values || jsonb_build_object(
      'מסמך', btrim('הצעת מחיר ' || coalesce(v_quote.number_display, '')),
      'תוקף', app.sms_hebrew_date(v_quote.valid_until, false));
    v_links := jsonb_build_object('קישור להצעה', '/f/quote/');
  elsif v_type = 'consent_confirm' then
    -- CAP-07 double opt-in: the confirmation of an awaiting public-form consent; the one rule decides
    -- (app.consent_confirmation_refusal over app.consent_confirmation_ok), the link is a CNS-10 token minted last
    v_problem := app.consent_confirmation_refusal(v_org.id, v_job, v_lead, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    v_links := jsonb_build_object('קישור לאישור', '/f/prefs/');
  elsif v_type = 'booking_deposit' then
    -- CAL-16 follow-up (owner (960) ב): the reminder of a booking's unpaid deposit, an hour before the booking is cancelled; the
    -- one rule decides (app.booking_deposit_refusal), and the payment page is only the provider's stored https page
    v_problem := app.booking_deposit_refusal(v_org.id, v_job, v_lead, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    select m.* into v_meeting from public.meetings m
      join app.booking_deposit_holds h on h.organization_id = m.organization_id and h.meeting_id = m.id
     where h.organization_id = v_org.id and h.id::text = (v_job.payload ->> 'booking_deposit_id');
    select l.hosted_url, l.amount_agorot into v_deposit_url, v_deposit_amount from public.payment_links l
     where l.organization_id = v_org.id and l.id = v_meeting.deposit_link_id;
    v_rep := coalesce(v_meeting.owner_id, v_rep);
    v_values := v_values || jsonb_build_object(
      'תאריך', app.sms_hebrew_date((v_meeting.starts_at at time zone v_zone)::date, true),
      'שעה', to_char(v_meeting.starts_at at time zone v_zone, 'HH24:MI'),
      'סכום', app.sms_amount_text(v_deposit_amount),
      'קישור לתשלום', v_deposit_url);
  elsif v_type = 'requested_document' and v_job.payload ? 'document_id' then
    -- DOC-15 (owner (453) ב): the accounting document, re-read in the job's business; the email branch's one rule decides
    -- (app.document_message_refusal: the document, the customer, the marked template with its link field, the request's stored
    -- choice for an automatic job)
    select * into v_ldoc from public.accounting_documents d
     where d.organization_id = v_org.id and d.id::text = (v_job.payload ->> 'document_id') for key share;
    v_problem := app.document_message_refusal(v_job, v_ldoc, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    -- no person sends a document's SMS: {שם הנציג} is the contact's owner while an active member who is not a viewer, else
    -- the business's name (the quote message's rule)
    v_quote_system := true;
    v_rep := v_owner;
    v_values := v_values || jsonb_build_object(
      'מסמך', btrim(app.document_type_label(v_ldoc.doc_type) || coalesce(' ' || v_ldoc.number, '')));
    v_links := jsonb_build_object('קישור למסמך', '/f/doc/');
  elsif v_type = 'requested_document' and v_job.payload ? 'signature_document_id' then
    -- SGN-03
    select * into v_doc from public.signature_documents d
     where d.organization_id = v_org.id and d.id::text = (v_job.payload ->> 'signature_document_id') for key share;
    if v_doc.id is not null and v_doc.deal_id is not null and v_doc.lead_id is null and v_doc.contact_id is null then
      select dl.contact_id into v_doc_contact from public.deals dl
       where dl.organization_id = v_org.id and dl.id = v_doc.deal_id and dl.deleted_at is null;
    else
      v_doc_contact := v_doc.contact_id;
    end if;
    if v_doc.id is null or v_doc.status not in ('sent', 'viewed') or v_doc.expired_at is not null or v_doc.erased_at is not null
       or v_doc.text_erased_at is not null or v_doc.expires_at is null or v_doc.expires_at <= now()
       or (v_lead is not null and v_doc.lead_id is distinct from v_lead)
       or (v_contact is not null and v_doc_contact is distinct from v_contact)
       or not exists (select 1 from app.signature_customer_reminders r
                       where r.organization_id = v_org.id and r.document_id = v_doc.id and r.job_id = v_job.id) then
      return jsonb_build_object('refused', 'document_changed');
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'signatures'), false)
       or not coalesce(v_settings.signature_customer_reminder, true) then
      return jsonb_build_object('refused', 'reminder_off');
    end if;
    v_values := v_values || jsonb_build_object(
      'שם המסמך', nullif(btrim(coalesce(v_doc.title, '')), ''),
      'תאריך', app.sms_hebrew_date((v_doc.expires_at at time zone v_zone)::date, false));
    v_links := jsonb_build_object('קישור', '/f/sign/');
  elsif v_type = 'collection' and v_job.payload ? 'recurring_charge_id' then
    -- SUB-08, owner (789) ב: the card-update notice after a failed automatic charge; the one rule decides
    -- (app.recurring_card_update_refusal), and the link is only the provider's stored page (app.recurring_card_update_url)
    v_problem := app.recurring_card_update_refusal(v_org.id, v_job, v_contact);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    if v_template.notice_kind is distinct from 'recurring_card_update' then
      return jsonb_build_object('refused', 'template_changed');
    end if;
    v_card_url := app.recurring_card_update_url(v_org.id, (v_job.payload ->> 'recurring_charge_id')::uuid);
    if v_card_url is null then
      return jsonb_build_object('refused', 'page_gone');
    end if;
    select r.amount_agorot into v_card_amount from public.recurring_charges r
     where r.organization_id = v_org.id and r.id = (v_job.payload ->> 'recurring_charge_id')::uuid;
    v_values := v_values || jsonb_build_object(
      'סכום', app.sms_amount_text(v_card_amount),
      'קישור לעדכון כרטיס', v_card_url);
  elsif v_type = 'collection' and v_job.payload ? 'collection_document_id' then
    -- COL-07
    select r.offset_days into v_offset from app.collection_reminders_sent r
     where r.organization_id = v_org.id and r.customer_job_id = v_job.id
       and r.document_id::text = (v_job.payload ->> 'collection_document_id');
    if not found then
      return jsonb_build_object('refused', 'document_changed');
    end if;
    v_problem := app.collection_customer_refusal(v_org.id, (v_job.payload ->> 'collection_document_id')::uuid, v_contact, v_offset);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    select * into v_adoc from public.accounting_documents d
     where d.organization_id = v_org.id and d.id = (v_job.payload ->> 'collection_document_id')::uuid;
    v_values := v_values || jsonb_build_object(
      'מסמך', btrim(app.document_type_label(v_adoc.doc_type) || coalesce(' ' || v_adoc.number, '')),
      'סכום', app.sms_amount_text(app.document_balance(v_org.id, v_adoc.id)),
      'מועד תשלום', app.sms_hebrew_date(v_adoc.due_date, false));
  elsif v_type = 'punch_card_notice' then
    -- PKG-03 / PKG-06
    select * into v_card from public.punch_cards c
     where c.organization_id = v_org.id and c.id::text = (v_job.payload ->> 'punch_card_id');
    if v_card.id is null or v_card.status <> 'active' or v_contact is null
       or (v_card.contact_id is distinct from v_contact and v_card.payer_contact_id is distinct from v_contact) then
      return jsonb_build_object('refused', 'card_changed');
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'punch_cards'), false) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    -- review (9): the business's switch for customer messages (PKG-03) still on
    if not coalesce((select s.customer_messages from public.punch_card_alert_settings s where s.organization_id = v_org.id), false) then
      return jsonb_build_object('refused', 'messages_off');
    end if;
    select v_card.entries_total - count(*)::integer into v_left from public.punch_card_uses u
     where u.organization_id = v_org.id and u.card_id = v_card.id and u.returned_at is null;
    v_values := v_values || jsonb_build_object(
      'שם הכרטיסייה', v_card.name,
      'כניסות', app.punch_card_entries_text(v_left),
      'תאריך', app.sms_hebrew_date(v_card.expires_on, false));
  elsif v_type = 'instant_reply' then
    -- SPD-04
    select * into v_submission from public.form_submissions s
     where s.organization_id = v_org.id and s.id::text = (v_job.payload ->> 'form_submission_id') and s.status <> 'spam';
    if v_submission.id is null
       or not exists (select 1 from app.instant_replies r
                       where r.organization_id = v_org.id and r.submission_id = v_submission.id and r.job_id = v_job.id) then
      return jsonb_build_object('refused', 'unsupported');
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'instant_reply'), false)
       or not exists (select 1 from public.forms f
                       where f.organization_id = v_org.id and f.id = v_submission.form_id and f.kind = 'form' and f.instant_reply) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    if app.normalize_phone(nullif(btrim(coalesce(v_submission.payload ->> 'phone', '')), '')) is distinct from v_phone then
      return jsonb_build_object('refused', 'address_changed');
    end if;
    if not (v_job.payload ? 'event_at') then
      return jsonb_build_object('refused', 'unsupported');
    end if;
    v_values := v_values || jsonb_build_object('שעה', to_char((v_job.payload ->> 'event_at')::timestamptz at time zone v_zone, 'HH24:MI'));
  elsif v_type = 'review_request' then
    -- RET-02: the person and the request from the request's own row
    select * into v_review from app.review_requests r
     where r.organization_id = v_org.id and r.id::text = (v_job.payload ->> 'review_request_id');
    if v_review.id is null or v_review.job_id is distinct from v_job.id
       or v_review.lead_id is distinct from v_lead or v_review.contact_id is distinct from v_contact then
      return jsonb_build_object('refused', 'request_changed');
    end if;
    select * into v_rsettings from public.review_request_settings s where s.organization_id = v_org.id;
    if not coalesce(app.org_has_feature(v_org.id, 'review_requests'), false) or not coalesce(v_rsettings.enabled, false) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    if coalesce(app.qr_external_off(v_org.id), true) then
      return jsonb_build_object('refused', 'link_blocked');
    end if;
    if not coalesce(app.review_url_ok(v_rsettings.review_url), false) then
      return jsonb_build_object('refused', 'link_invalid');
    end if;
    v_values := v_values || jsonb_build_object('קישור לביקורת', v_rsettings.review_url);
  elsif v_type = 'nps_survey' then
    -- RET-03 follow-up (owner (977) א): the NPS survey (marketing: the envelope and the unsubscribe link come below); the one
    -- rule decides (app.nps_survey_refusal), the answer page's link is minted last
    v_problem := app.nps_survey_refusal(v_org.id, v_job, v_lead, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    v_links := jsonb_build_object('קישור לסקר', '/f/nps/');
  elsif v_type not in ('marketing', 'requested_document', 'collection') then
    return jsonb_build_object('refused', 'unsupported');
  end if;

  v_values := v_values || jsonb_build_object('שם הנציג',
    coalesce((select nullif(btrim(coalesce(p.full_name, '')), '') from public.profiles p
                join public.memberships ms on ms.user_id = p.id and ms.organization_id = v_org.id and ms.status = 'active'
               -- EML-02 (15 November 2026): an automation's rep is an active member who is not a viewer; QUO-18: so is the
               -- quote's owner on a message no person sent
               where p.id = v_rep and (not (v_job.payload ? 'automation_id' or v_quote_system) or ms.role <> 'viewer')),
             -- QUO-18: a message no person sent, whose owner is not such a member, is signed with the business's name
             case when v_quote_system then v_org.name end));

  -- HEB-07: an English template gets the values the system writes in words in English (dates, entries, document names)
  if v_template.locale = 'en' then
    v_values := app.message_values_english(v_values);
  end if;

  -- marketing types: the envelope and the unsubscribe link (CNS-07: no type = marketing)
  v_body := v_template.body;
  if not (v_type = any (app.service_message_types())) then
    -- HEB-07, owner (684) ב: the envelope in the CUSTOMER's language (app.customer_locale), whatever the template's
    v_body := case when app.customer_locale(v_org.id, v_contact, v_lead) = 'en' then app.sms_marketing_envelope_en(v_body) else app.sms_marketing_envelope(v_body) end;
    v_links := v_links || jsonb_build_object('קישור הסרה', '/f/unsub/');
  end if;
  -- only the links the text holds
  select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) into v_links
    from jsonb_each_text(v_links) as e(k, v) where strpos(v_body, '{' || k || '}') > 0;
  if v_links <> '{}'::jsonb and v_site is null then
    return jsonb_build_object('refused', 'site_url');
  end if;

  -- judged with placeholders of the tokens' exact length before anything is minted
  v_text := app.sms_fill(v_body, v_values || (select coalesce(jsonb_object_agg(k, v_site || v || v_placeholder), '{}'::jsonb)
                                                 from jsonb_each_text(v_links) as e(k, v)), v_gender);
  if app.sms_unfilled_in(v_body, v_values || (select coalesce(jsonb_object_agg(k, 'x'), '{}'::jsonb)
                                                from jsonb_each_text(v_links) as e(k, v)), v_gender) then
    return jsonb_build_object('refused', 'unfilled_field');
  end if;
  v_problem := app.message_filled_problem('sms', v_type, null, v_text);
  if v_problem is not null then
    return jsonb_build_object('refused', v_problem);
  end if;

  -- the links, last
  if v_links ? 'קישור' then
    if v_type = 'meeting_reminder' then
      v_answer := public.meeting_reminder_link(v_job.id, p_lease);
      if v_answer ? 'refused' then
        return jsonb_build_object('refused', v_answer ->> 'refused');
      end if;
      v_link_token := v_answer ->> 'token';
    else
      v_link_token := app.signature_link_issue(v_doc);
    end if;
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור', v_site || (v_links ->> 'קישור') || v_link_token);
  end if;
  if v_links ? 'קישור להצעה' then
    -- QUO-18: a new customer link for this message (since 021285 added beside the quote's earlier links)
    v_link_token := app.quote_message_link_issue(v_quote,
                      case when (v_job.payload ->> 'sent_by_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                           then (v_job.payload ->> 'sent_by_user_id')::uuid end, v_job.id);
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור להצעה', v_site || (v_links ->> 'קישור להצעה') || v_link_token);
  end if;
  if v_links ? 'קישור למסמך' then
    -- DOC-15 (owner (453) ב): one more live link of the document (021338, made_by message), minted last
    v_link_token := app.document_message_link_issue(v_ldoc, null, v_job.id);
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור למסמך', v_site || (v_links ->> 'קישור למסמך') || v_link_token);
  end if;
  if v_links ? 'קישור לאישור' then
    -- CAP-07 double opt-in: the confirmation link (a CNS-10 token of the awaiting entry's record and consent channel)
    v_link_token := app.consent_confirmation_link_issue(v_org.id, v_job.id);
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור לאישור', v_site || (v_links ->> 'קישור לאישור') || v_link_token);
  end if;
  if v_links ? 'קישור לסקר' then
    -- RET-03 follow-up: the survey's answer page (a new token for this lease; the request keeps only its SHA-256)
    v_link_token := app.nps_survey_link_issue(v_org.id, v_job.id);
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור לסקר', v_site || (v_links ->> 'קישור לסקר') || v_link_token);
  end if;
  if v_links ? 'קישור הסרה' then
    v_answer := public.consent_preference_link_for_job(v_job.id, p_lease);
    if v_answer ? 'refused' then
      return jsonb_build_object('refused', v_answer ->> 'refused');
    end if;
    v_link_token := v_answer ->> 'token';
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור הסרה', v_site || (v_links ->> 'קישור הסרה') || v_link_token);
  end if;
  v_text := app.sms_fill(v_body, v_values, v_gender);
  if app.sms_unfilled_in(v_body, v_values, v_gender) or app.message_filled_problem('sms', v_type, null, v_text) is not null then
    return jsonb_build_object('refused', 'changed');
  end if;

  return jsonb_build_object('to', v_phone, 'sender', app.sms_effective_sender(v_org.id), 'text', v_text);
end;
$function$;
revoke all on function app.sms_compose_core(uuid, uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- HEB-07: 021776's English rows plus the survey's two (31, 32)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.english_notice_texts()
 RETURNS TABLE(n integer, notice_kind text, channel text, message_type text, name text, subject text, body text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select * from (values
    (1, 'meeting_confirm', 'sms', 'meeting_reminder', 'פגישה: אישור (SMS, אנגלית)', null::text,
        'Hello {שם פרטי}, your meeting with {שם העסק} is set for {תאריך} at {שעה}{, at {מיקום}}. To confirm, cancel or change: {קישור}. {שם העסק}, {טלפון העסק}'),
    (2, 'meeting_confirm', 'email', 'meeting_reminder', 'פגישה: אישור (אימייל, אנגלית)', 'Your meeting with {שם העסק}',
        'Hello {שם פרטי}, your meeting with {שם העסק} is set for {תאריך} at {שעה}{, at {מיקום}}. To confirm, cancel or change: {קישור}. {שם העסק}, {טלפון העסק}'),
    (3, 'meeting_day', 'sms', 'meeting_reminder', 'פגישה: תזכורת יום לפני (SMS, אנגלית)', null::text,
        'Reminder: tomorrow, {תאריך} at {שעה}, meeting with {שם העסק}{ at {מיקום}}. To confirm, cancel or change: {קישור}. {שם העסק}, {טלפון העסק}'),
    (4, 'meeting_day', 'email', 'meeting_reminder', 'פגישה: תזכורת יום לפני (אימייל, אנגלית)', 'Reminder: your meeting tomorrow with {שם העסק}',
        'Reminder: tomorrow, {תאריך} at {שעה}, meeting with {שם העסק}{ at {מיקום}}. To confirm, cancel or change: {קישור}. {שם העסק}, {טלפון העסק}'),
    (5, 'meeting_hour', 'sms', 'meeting_reminder', 'פגישה: תזכורת שעה לפני (SMS, אנגלית)', null::text,
        'Your meeting with {שם העסק} starts at {שעה}{, at {מיקום}}. {שם העסק}, {טלפון העסק}'),
    (6, 'meeting_hour', 'email', 'meeting_reminder', 'פגישה: תזכורת שעה לפני (אימייל, אנגלית)', 'Your meeting with {שם העסק} starts at {שעה}',
        'Your meeting with {שם העסק} starts at {שעה}{, at {מיקום}}. {שם העסק}, {טלפון העסק}'),
    (7, 'meeting_moved', 'sms', 'meeting_reminder', 'פגישה: מועד חדש (SMS, אנגלית)', null::text,
        'Your meeting with {שם העסק} has moved to {תאריך} at {שעה}{, at {מיקום}}. To confirm, cancel or change: {קישור}. {שם העסק}, {טלפון העסק}'),
    (8, 'meeting_moved', 'email', 'meeting_reminder', 'פגישה: מועד חדש (אימייל, אנגלית)', 'Your meeting with {שם העסק} has a new time',
        'Your meeting with {שם העסק} has moved to {תאריך} at {שעה}{, at {מיקום}}. To confirm, cancel or change: {קישור}. {שם העסק}, {טלפון העסק}'),
    (9, 'punch_card_low', 'sms', 'punch_card_notice', 'כרטיסייה: נשארו מעט כניסות (אנגלית)', null::text,
        'Hello {שם פרטי}, your punch card {שם הכרטיסייה} has {כניסות}. Details: {טלפון העסק}. {שם העסק}'),
    (10, 'punch_card_expiry', 'sms', 'punch_card_notice', 'כרטיסייה: התוקף מתקרב (אנגלית)', null::text,
        'Hello {שם פרטי}, your punch card {שם הכרטיסייה} is valid until {תאריך}. Details: {טלפון העסק}. {שם העסק}'),
    (11, 'signature_reminder', 'sms', 'requested_document', 'מסמך לחתימה: תזכורת (SMS, אנגלית)', null::text,
        'Hello {שם פרטי}, the document "{שם המסמך}" from {שם העסק} is waiting for your signature until {תאריך}: {קישור}. {שם העסק}, {טלפון העסק}'),
    (12, 'signature_reminder', 'email', 'requested_document', 'מסמך לחתימה: תזכורת (אימייל, אנגלית)', 'A document from {שם העסק} is waiting for your signature',
        'Hello {שם פרטי}, the document "{שם המסמך}" from {שם העסק} is waiting for your signature until {תאריך}: {קישור}. {שם העסק}, {טלפון העסק}'),
    (13, 'collection_reminder', 'sms', 'collection', 'גבייה: תזכורת ללקוח (SMS, אנגלית)', null::text,
        'Hello {שם פרטי}, a reminder from {שם העסק}: {מסמך} for {סכום}, payment due {מועד תשלום}. If you have already paid, thank you. Details: {טלפון העסק}'),
    (14, 'collection_reminder', 'email', 'collection', 'גבייה: תזכורת ללקוח (אימייל, אנגלית)', 'Payment reminder from {שם העסק}',
        'Hello {שם פרטי}, a reminder from {שם העסק}: {מסמך} for {סכום}, payment due {מועד תשלום}. If you have already paid, thank you. Details: {טלפון העסק}'),
    (15, 'review_request', 'sms', 'review_request', 'בקשת ביקורת (SMS, אנגלית)', null::text,
        'Hello {שם פרטי}, thank you for choosing {שם העסק}. We would be grateful if you took a minute to write us a review: {קישור לביקורת}'),
    (16, 'review_request', 'email', 'review_request', 'בקשת ביקורת (אימייל, אנגלית)', 'We would love to hear from you, {שם העסק}',
        'Hello {שם פרטי}, thank you for choosing {שם העסק}. We would be grateful if you took a minute to write us a review: {קישור לביקורת}. Questions: {טלפון העסק}'),
    (17, 'quote_reminder', 'email', 'requested_document', 'הצעת מחיר: תזכורת (אימייל, אנגלית)', 'Reminder: your quote from {שם העסק}',
        'Hello {שם פרטי},' || chr(10) || chr(10) || 'Just a reminder that your quote is waiting for you here: {קישור להצעה}{ The quote is valid until {תוקף}.}' || chr(10) || chr(10) || '{שם הנציג}, {שם העסק}'),
    (18, 'quote_reminder', 'sms', 'requested_document', 'הצעת מחיר: תזכורת (SMS, אנגלית)', null::text,
        'Hello {שם פרטי}, a reminder: your quote from {שם העסק} is waiting for you here: {קישור להצעה}{ Valid until {תוקף}.} {שם העסק}'),
    (19, 'document_link', 'email', 'requested_document', 'מסמך ללקוח (אימייל, אנגלית)', '{מסמך} from {שם העסק}',
        'Hello {שם פרטי},' || chr(10) || chr(10) || '{מסמך} from {שם העסק} is waiting for you here: {קישור למסמך}' || chr(10) || chr(10)
          || 'For any question you can contact us{ by phone at {טלפון העסק}}.' || chr(10) || chr(10) || '{שם העסק}'),
    (20, 'document_link', 'sms', 'requested_document', 'מסמך ללקוח (SMS, אנגלית)', null::text,
        '{שם העסק}: {מסמך} is waiting for you here: {קישור למסמך}'),
    (21, 'instant_reply_open', 'sms', 'instant_reply', 'מענה מיידי: בשעות הפעילות (SMS, אנגלית)', null::text,
        'Hello {שם פרטי}, we received your inquiry to {שם העסק}. We will get back to you by {שעה}. {שם העסק}, {טלפון העסק}'),
    (22, 'instant_reply_closed', 'sms', 'instant_reply', 'מענה מיידי: מחוץ לשעות הפעילות (SMS, אנגלית)', null::text,
        'Hello {שם פרטי}, we received your inquiry to {שם העסק}. We will get back to you on the next working day by {שעה}. {שם העסק}, {טלפון העסק}'),
    (23, 'instant_reply_open', 'email', 'instant_reply', 'מענה מיידי: בשעות הפעילות (אימייל, אנגלית)', 'We received your inquiry to {שם העסק}',
        'Hello {שם פרטי}, we received your inquiry to {שם העסק}. We will get back to you by {שעה}. {שם העסק}, {טלפון העסק}'),
    (24, 'instant_reply_closed', 'email', 'instant_reply', 'מענה מיידי: מחוץ לשעות הפעילות (אימייל, אנגלית)', 'We received your inquiry to {שם העסק}',
        'Hello {שם פרטי}, we received your inquiry to {שם העסק}. We will get back to you on the next working day by {שעה}. {שם העסק}, {טלפון העסק}'),
    (25, 'recurring_card_update', 'sms', 'collection', 'עדכון כרטיס אחרי חיוב שנכשל (SMS, אנגלית)', null::text,
        'Hello {שם פרטי}, your payment to {שם העסק} did not go through. Update your card: {קישור לעדכון כרטיס}'),
    (26, 'recurring_card_update', 'email', 'collection', 'עדכון כרטיס אחרי חיוב שנכשל (אימייל, אנגלית)', 'Update your payment method for {שם העסק}',
        'Hello {שם פרטי}, the charge of {סכום} for {שם העסק} did not go through on your saved card. Details: {טלפון העסק}. To update your payment method on the clearing provider''s secure page: {קישור לעדכון כרטיס}'),
    (27, 'consent_confirmation', 'sms', 'consent_confirm', 'אישור הרשמה לדיוור (SMS, אנגלית)', null::text,
        '{שם העסק}: you asked to get updates from us. To confirm: {קישור לאישור}'),
    (28, 'consent_confirmation', 'email', 'consent_confirm', 'אישור הרשמה לדיוור (אימייל, אנגלית)', 'Confirm getting updates from {שם העסק}',
        'Hello {שם פרטי},' || chr(10) || chr(10) || 'You ticked a box on a form of {שם העסק} to get updates and offers from us. To confirm, open the link and tick the confirmation: {קישור לאישור}' || chr(10) || chr(10)
          || 'If you did not ask, you can ignore this message: we will not send you marketing messages.' || chr(10) || chr(10) || '{שם העסק}'),
    (29, 'deposit_reminder', 'sms', 'booking_deposit', 'מקדמה שלא שולמה: תזכורת (SMS, אנגלית)', null::text,
        '{שם העסק}: your booking on {תאריך} at {שעה} is waiting for a deposit of {סכום}. Without payment within the hour it will be cancelled. To pay: {קישור לתשלום}'),
    (30, 'deposit_reminder', 'email', 'booking_deposit', 'מקדמה שלא שולמה: תזכורת (אימייל, אנגלית)', 'Your booking with {שם העסק} is waiting for a deposit',
        'Hello {שם פרטי},' || chr(10) || chr(10) || 'Your booking with {שם העסק} on {תאריך} at {שעה} is waiting for a deposit of {סכום}. If it is not paid within the next hour, the booking will be cancelled and the time freed.' || chr(10) || chr(10)
          || 'To pay on the clearing provider''s secure page: {קישור לתשלום}' || chr(10) || chr(10) || '{Questions - {טלפון העסק}}' || chr(10) || chr(10) || '{שם העסק}'),
    (31, 'nps_survey', 'sms', 'nps_survey', 'סקר המלצה (SMS, אנגלית)', null::text,
        'Hello {שם פרטי}, how likely are you to recommend {שם העסק} to a friend? A quick rating from 0 to 10: {קישור לסקר}'),
    (32, 'nps_survey', 'email', 'nps_survey', 'סקר המלצה (אימייל, אנגלית)', 'A quick question from {שם העסק}',
        'Hello {שם פרטי}, how likely are you to recommend {שם העסק} to a friend or colleague? We would be grateful for a half-minute rating from 0 to 10, and a few words if you like: {קישור לסקר}. Questions: {טלפון העסק}')
  ) as d(n, notice_kind, channel, message_type, name, subject, body)
$function$;
revoke all on function app.english_notice_texts() from public, anon, authenticated, service_role;


-- ----------------------------------------------------------------------------
-- A survey sent counts as work: app.sample_untouched (021716's body) and app.import_record_worked (021721's body), each plus
-- the app.nps_requests lines (marked)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.sample_untouched(p_org uuid, p_type text, p_id uuid, p_snapshot jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_col text := p_type || '_id';
  v_found boolean;
begin
  if app.sample_row(p_org, p_type, p_id) is distinct from p_snapshot then
    return false;
  end if;
  -- CAL-16: a waitlist entry of a sample lead or contact is real work
  if p_type = 'lead' and exists (select 1 from public.booking_waitlist_entries w where w.organization_id = p_org and w.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from public.booking_waitlist_entries w where w.organization_id = p_org and w.contact_id = p_id) then
    return false;
  end if;
  -- PKG-05: a class enrollment of a sample lead or contact is real work
  if p_type = 'lead' and exists (select 1 from public.class_enrollments ce where ce.organization_id = p_org and ce.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from public.class_enrollments ce where ce.organization_id = p_org and ce.contact_id = p_id) then
    return false;
  end if;
  -- BIZ-05: a prefill link sent to a sample lead or contact (schema app; only those two types have one)
  if p_type = 'lead' and exists (select 1 from app.prefill_links pl where pl.organization_id = p_org and pl.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from app.prefill_links pl where pl.organization_id = p_org and pl.contact_id = p_id) then
    return false;
  end if;
  -- RET-03: a score recorded on a sample contact is real work
  if p_type = 'contact' and exists (select 1 from public.nps_responses r where r.organization_id = p_org and r.contact_id = p_id) then
    return false;
  end if;
  -- RET-03 (977) א: a survey sent to a sample contact is real work
  if p_type = 'contact' and exists (select 1 from app.nps_requests r where r.organization_id = p_org and r.contact_id = p_id) then
    return false;
  end if;
  -- RET-04: a referral link made for a sample contact is real work
  if p_type = 'contact' and exists (select 1 from public.referral_links l where l.organization_id = p_org and l.contact_id = p_id) then
    return false;
  end if;
  if p_type = 'task' then
    -- TASK-06: a sample task a person gave steps to is real work
    return not exists (select 1 from public.task_checklist_items i where i.organization_id = p_org and i.task_id = p_id)
       -- TASK-06 part B: a sub-task a person added under it (sample data makes none)
       and not exists (select 1 from public.tasks c where c.organization_id = p_org and c.parent_task_id = p_id);
  end if;
  -- notes, files and meetings are never sample data; nor a library link (LIB-02)
  execute format(
    'select exists (select 1 from public.activities where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.files where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.meetings where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.library_links where organization_id = $1 and %1$I = $2)
         -- REC-12: sample data shares nothing; a share a person made is real work
         or exists (select 1 from public.record_shares where organization_id = $1 and %1$I = $2)', v_col)
    into v_found using p_org, p_id;
  if v_found then
    return false;
  end if;
  -- a task that is not an unchanged sample task, or one a person gave steps to (TASK-06; removing the record would
  -- take such a task with it)
  execute format(
    'select exists (select 1 from public.tasks t where t.organization_id = $1 and t.%1$I = $2
                     and (not app.sample_pristine($1, ''task'', t.id)
                          or exists (select 1 from public.task_checklist_items i
                                      where i.organization_id = t.organization_id and i.task_id = t.id)))', v_col)
    into v_found using p_org, p_id;
  if v_found then
    return false;
  end if;
  if p_type = 'lead' then
    return not exists (select 1 from public.form_submissions f where f.organization_id = p_org and f.lead_id = p_id)
       -- CNS-01: sample data records no consent; one recorded is real work
       and not exists (select 1 from public.consents cn where cn.organization_id = p_org and cn.lead_id = p_id)
       -- CON-06: a referral by the lead
       and not exists (select 1 from public.contact_relations cr where cr.organization_id = p_org and cr.lead_id = p_id)
       -- SEG-01: put in a list by a person
       and not exists (select 1 from public.segment_members sm where sm.organization_id = p_org and sm.lead_id = p_id)
       -- MSG-03: sample data sends no messages; one sent or received is real
       and not exists (select 1 from public.messages ms where ms.organization_id = p_org and ms.lead_id = p_id);
  elsif p_type = 'contact' then
    return not exists (select 1 from public.deal_contacts dc where dc.organization_id = p_org and dc.contact_id = p_id)
       and not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_contact_id = p_id)
       and not exists (select 1 from public.deals d where d.organization_id = p_org and d.contact_id = p_id
                         and not app.sample_untouched_id(p_org, 'deal', d.id))
       -- CON-01: sample data adds no further phones or emails; one added is real work
       and not exists (select 1 from public.contact_channels ch where ch.organization_id = p_org and ch.contact_id = p_id)
       -- CNS-01: a consent recorded on it
       and not exists (select 1 from public.consents cn where cn.organization_id = p_org and cn.contact_id = p_id)
       -- CON-05: a further company, or a role at the primary one
       and not exists (select 1 from public.contact_companies cc where cc.organization_id = p_org and cc.contact_id = p_id
                         and (not cc.is_primary or cc.title is not null))
       -- CON-06: sample data makes no relations; one made is real work
       and not exists (select 1 from public.contact_relations cr where cr.organization_id = p_org and p_id in (cr.contact_id, cr.related_contact_id))
       -- QUO-01: sample data makes no quotes; one made is real work
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.contact_id = p_id)
       -- ORD-01: sample data makes no orders; one made is real work
       and not exists (select 1 from public.orders od where od.organization_id = p_org and p_id in (od.contact_id, od.delivery_contact_id))
       -- DOC-01: sample data records no documents; one recorded is real work
       and not exists (select 1 from public.accounting_documents ad where ad.organization_id = p_org and ad.contact_id = p_id)
       -- PAY-01: sample data records no payments; one recorded is real work
       and not exists (select 1 from public.payments pm where pm.organization_id = p_org and pm.contact_id = p_id)
       -- EXP-01: sample data records no expenses; one recorded with it as the supplier is real work
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.supplier_contact_id = p_id)
       -- LNK-02: sample data makes no payment links; one made is real work
       and not exists (select 1 from public.payment_links pl where pl.organization_id = p_org and pl.contact_id = p_id)
       -- COL-05: sample data holds nobody; a hold set is real work
       and not exists (select 1 from public.customer_holds ch where ch.organization_id = p_org and ch.contact_id = p_id)
       -- PL-04 (lane w5-a): a special price set for the customer is real work
       and not exists (select 1 from public.customer_prices cp where cp.organization_id = p_org and cp.contact_id = p_id)
       -- RVW-64 (COL-03): sample data makes no payment promises; one recorded on the customer is real work
       and not exists (select 1 from public.payment_promises pp where pp.organization_id = p_org and pp.contact_id = p_id)
       -- SEG-01: put in a list by a person
       and not exists (select 1 from public.segment_members sm where sm.organization_id = p_org and sm.contact_id = p_id)
       -- MSG-03
       and not exists (select 1 from public.messages ms where ms.organization_id = p_org and ms.contact_id = p_id)
       -- TKT-01: sample data opens no tickets; one opened is real work (it would lose its customer)
       and not exists (select 1 from public.tickets tk where tk.organization_id = p_org and tk.contact_id = p_id)
       -- PKG-01: a punch card opened by a person is real work (the card would go with the contact); VRT-03: the sample
       -- data's own card counts as sample while it is unchanged and unused (app.sample_punch_card_pristine)
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.contact_id = p_id
                         and not app.sample_punch_card_pristine(p_org, pc.id))
       -- PKG-06: named as the service recipient of a line, or the payer of a card
       and not exists (select 1 from public.quote_lines ql where ql.organization_id = p_org and ql.recipient_contact_id = p_id)
       and not exists (select 1 from public.order_lines ol where ol.organization_id = p_org and ol.recipient_contact_id = p_id)
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.payer_contact_id = p_id)
       -- SUB-01: sample data makes no recurring billing; one made is real work (it would go with the contact)
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.contact_id = p_id)
       -- PRJ-01: sample data makes no projects; one made for the contact is real work
       and not exists (select 1 from public.projects pj where pj.organization_id = p_org and pj.contact_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request on the contact (pending, or unrecorded: it may exist at the provider)
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (ir.source ->> 'contact_id' = p_id::text or (ir.source ->> 'kind' = 'contact' and ir.source ->> 'id' = p_id::text)));
  elsif p_type = 'company' then
    return not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_company_id = p_id)
       and not exists (select 1 from public.companies c where c.organization_id = p_org and c.parent_company_id = p_id)
       and not exists (select 1 from public.contacts c where c.organization_id = p_org and c.company_id = p_id
                         and not app.sample_untouched_id(p_org, 'contact', c.id))
       and not exists (select 1 from public.deals d where d.organization_id = p_org and d.company_id = p_id
                         and not app.sample_untouched_id(p_org, 'deal', d.id))
       -- CON-05: someone linked to it as a further company, or given a role there
       and not exists (select 1 from public.contact_companies cc where cc.organization_id = p_org and cc.company_id = p_id
                         and (not cc.is_primary or cc.title is not null))
       -- QUO-01
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.company_id = p_id)
       -- ORD-01
       and not exists (select 1 from public.orders od where od.organization_id = p_org and od.company_id = p_id)
       -- COL-05
       and not exists (select 1 from public.customer_holds ch where ch.organization_id = p_org and ch.company_id = p_id)
       -- PL-04 (lane w5-a): a special price set for the customer is real work
       and not exists (select 1 from public.customer_prices cp where cp.organization_id = p_org and cp.company_id = p_id)
       -- TKT-01: a ticket of the company
       and not exists (select 1 from public.tickets tk where tk.organization_id = p_org and tk.company_id = p_id)
       -- RVW-64 (COL-03): a payment promise on the company, or on one of its own documents (an opening balance)
       and not exists (select 1 from public.payment_promises pp where pp.organization_id = p_org and pp.company_id = p_id)
       and not exists (select 1 from public.payment_promises pp
                         join public.accounting_documents ad on ad.organization_id = pp.organization_id and ad.id = pp.document_id
                        where pp.organization_id = p_org and ad.company_id = p_id)
       -- PKG-06: the company paid for a card someone else holds
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.payer_company_id = p_id)
       -- SUB-01: a recurring billing of the company
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.company_id = p_id)
       -- EXP-01: an expense recorded with the company as the supplier
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.supplier_company_id = p_id)
       -- PRJ-01: a project of the company
       and not exists (select 1 from public.projects pj where pj.organization_id = p_org and pj.company_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request whose customer is the company
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null and ir.source ->> 'company_id' = p_id::text);
  else -- deal
    return not exists (select 1 from public.deal_contacts dc where dc.organization_id = p_org and dc.deal_id = p_id)
       and not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_deal_id = p_id)
       -- DLI-01: sample data adds no product lines; one added is real work
       and not exists (select 1 from public.deal_lines dl where dl.organization_id = p_org and dl.deal_id = p_id)
       -- QUO-01
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.deal_id = p_id)
       -- ORD-01
       and not exists (select 1 from public.orders od where od.organization_id = p_org and od.deal_id = p_id)
       -- DOC-01
       and not exists (select 1 from public.accounting_documents ad where ad.organization_id = p_org and ad.deal_id = p_id)
       -- PAY-01
       and not exists (select 1 from public.payments pm where pm.organization_id = p_org and pm.deal_id = p_id)
       -- EXP-01: an expense recorded on the deal
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.deal_id = p_id)
       -- SUB-03: a recurring billing made from the deal
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.deal_id = p_id)
       -- PRJ-01: a project made from the deal
       and not exists (select 1 from public.projects pj where pj.organization_id = p_org and pj.deal_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request on the deal
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (ir.source ->> 'deal_id' = p_id::text or (ir.source ->> 'kind' = 'deal' and ir.source ->> 'id' = p_id::text)));
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION app.import_record_worked(p_org uuid, p_type text, p_id uuid, p_since timestamp with time zone, p_job uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_col text := case p_type when 'lead' then 'lead_id' when 'contact' then 'contact_id'
                            when 'company' then 'company_id' when 'deal' then 'deal_id' end;
  v_found boolean;
begin
  -- RVW-36: an imported task is worked on when a checklist step was added after the import or any step is done
  if p_type = 'task' then
    return exists (select 1 from public.task_checklist_items x
                    where x.organization_id = p_org and x.task_id = p_id
                      and (x.created_at > p_since or x.done_at is not null))
        -- TASK-06 part B: a sub-task added under it (an import makes none)
        or exists (select 1 from public.tasks c where c.organization_id = p_org and c.parent_task_id = p_id);
  end if;
  -- no other records are linked to an imported task; its own row and its steps are the whole story
  if v_col is null then
    return false;
  end if;
  execute format(
    'select exists (select 1 from public.activities x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3
                                          and not (x.type = ''import_note'' and coalesce(x.metadata ->> ''import_job_id'' = $4::text, false))
                                          -- GAP-12: the timeline entries of the opening balances of this import
                                          -- (null-safe like the line above: a system entry without a kind stays work)
                                          and not coalesce(x.type = ''system'' and x.metadata ->> ''kind'' in (''document_recorded'', ''document_cancelled'')
                                                   and exists (select 1 from public.accounting_documents ad
                                                                where ad.organization_id = $1 and ad.id::text = x.metadata ->> ''document_id''
                                                                  and ad.import_job_id = $4), false))
         or exists (select 1 from public.tasks x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3
                                          -- COL-04: the reminder task of a document of this import (an opening balance)
                                          and not coalesce(exists (select 1 from public.accounting_documents ad
                                                                    where ad.organization_id = $1 and ad.id = x.collection_document_id
                                                                      and ad.import_job_id = $4), false))
         or exists (select 1 from public.meetings x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         or exists (select 1 from public.files x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         or exists (select 1 from public.record_followers x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         -- RVW-91 (LIB-02): a library link sent to it (an import makes none; undoing would kill the link sent to the customer)
         or exists (select 1 from public.library_links x where x.organization_id = $1 and x.%1$I = $2)
         -- RVW-163 (REC-12): shared with a member (an import shares nothing)
         or exists (select 1 from public.record_shares x where x.organization_id = $1 and x.%1$I = $2)',
    v_col)
    into v_found using p_org, p_id, p_since, p_job;
  if v_found then
    return true;
  end if;
  if p_type = 'lead' then
    -- CNS-05: the import's own consents are part of the import, not work on the record
    return exists (select 1 from public.consents x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since
                    and x.import_job_id is distinct from p_job)
        -- CON-06: a referral by the lead, made after the import
        or exists (select 1 from public.contact_relations x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since)
        -- SEG-01: put in a static segment after the import
        or exists (select 1 from public.segment_members x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since)
        -- RVW-91: a message sent or received (MSG-03), or a prefill link made for it (BIZ-05), as app.sample_untouched
        or exists (select 1 from public.messages x where x.organization_id = p_org and x.lead_id = p_id)
        or exists (select 1 from app.prefill_links x where x.organization_id = p_org and x.lead_id = p_id)
        -- RVW-245 (021721): put on a campaign's recipient list (any row but one the sweep skipped; an import makes none)
        or exists (select 1 from public.campaign_recipients x where x.organization_id = p_org and x.lead_id = p_id and x.status <> 'skipped');
  elsif p_type = 'contact' then
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.contact_id = p_id)
        -- ORD-01: an order is always made after the import
        or exists (select 1 from public.orders x where x.organization_id = p_org and p_id in (x.contact_id, x.delivery_contact_id))
        -- DOC-01: a document is always recorded after the import
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.contact_id = p_id
                     -- GAP-12: the job's own opening balance is part of the import
                     and x.import_job_id is distinct from p_job)
        -- PAY-01: a payment is always recorded after the import
        or exists (select 1 from public.payments x where x.organization_id = p_org and x.contact_id = p_id)
        -- EXP-01: an expense is always recorded after the import (it names the contact as its supplier)
        or exists (select 1 from public.expenses x where x.organization_id = p_org and x.supplier_contact_id = p_id)
        -- LNK-02: a payment link is always made after the import
        or exists (select 1 from public.payment_links x where x.organization_id = p_org and x.contact_id = p_id)
        -- COL-05: a hold is always set after the import
        or exists (select 1 from public.customer_holds x where x.organization_id = p_org and x.contact_id = p_id)
        -- PL-04 (lane w5-a): a special price is always set after the import
        or exists (select 1 from public.customer_prices x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-64 (COL-03): a payment promise is always recorded after the import: on the customer, or on one of its
        -- documents (the job's own opening balance included, which the document line above leaves out)
        or exists (select 1 from public.payment_promises x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.payment_promises x
                     join public.accounting_documents ad on ad.organization_id = x.organization_id and ad.id = x.document_id
                    where x.organization_id = p_org and ad.contact_id = p_id)
        -- RET-04 / RET-03: a referral link or a recommendation score is always made after the import
        or exists (select 1 from public.referral_links x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.nps_responses x where x.organization_id = p_org and x.contact_id = p_id)
        -- RET-03 (977) א: a survey sent to the contact is always made after the import
        or exists (select 1 from app.nps_requests x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.consents x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.contact_channels x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        -- put on a deal later, or a deal from outside this import points at it
        or exists (select 1 from public.deal_contacts x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.contact_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- CON-05: a company linked, or a role changed, after the import
        or exists (select 1 from public.contact_companies x where x.organization_id = p_org and x.contact_id = p_id
                     and greatest(x.created_at, x.updated_at) > p_since)
        -- CON-06: a relation made after the import, on either side
        or exists (select 1 from public.contact_relations x where x.organization_id = p_org
                     and p_id in (x.contact_id, x.related_contact_id) and x.created_at > p_since)
        -- SEG-01: put in a static segment after the import
        or exists (select 1 from public.segment_members x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        -- PKG-01 (review finding 7): a punch card opened for it (the card would go with the contact); GAP-12: the job's
        -- own imported card is part of the import until someone uses, moves or changes it (an imported entry is no use)
        or exists (select 1 from public.punch_cards x where x.organization_id = p_org and x.contact_id = p_id
                     and (x.import_job_id is null or x.import_job_id is distinct from p_job or x.status <> 'active' or x.transferred_at is not null
                          or x.updated_at <> x.created_at
                          or exists (select 1 from public.punch_card_uses u
                                      where u.organization_id = p_org and u.card_id = x.id and not u.imported)))
        -- PKG-06: named as the service recipient of a line, or the payer of a card
        or exists (select 1 from public.quote_lines x where x.organization_id = p_org and x.recipient_contact_id = p_id)
        or exists (select 1 from public.order_lines x where x.organization_id = p_org and x.recipient_contact_id = p_id)
        or exists (select 1 from public.punch_cards x where x.organization_id = p_org and x.payer_contact_id = p_id)
        -- SUB-01: a recurring billing of the contact
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-91: a message sent or received (MSG-03), or a prefill link made for it (BIZ-05), as app.sample_untouched
        or exists (select 1 from public.messages x where x.organization_id = p_org and x.contact_id = p_id)
        -- TKT-01: a ticket opened for it (an import opens none)
        or exists (select 1 from public.tickets x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-245 (021721): a project opened for it, or put on a campaign's recipient list (an import makes neither)
        or exists (select 1 from public.projects x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.campaign_recipients x where x.organization_id = p_org and x.contact_id = p_id and x.status <> 'skipped')
        or exists (select 1 from app.prefill_links x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request on the contact (an import makes none)
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (x.source ->> 'contact_id' = p_id::text or (x.source ->> 'kind' = 'contact' and x.source ->> 'id' = p_id::text)));
  elsif p_type = 'company' then
    -- a contact, deal or company from outside this import points at it (made later, or moved onto it later)
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.orders x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.customer_holds x where x.organization_id = p_org and x.company_id = p_id)
        -- PL-04 (lane w5-a): a special price is always set after the import
        or exists (select 1 from public.customer_prices x where x.organization_id = p_org and x.company_id = p_id)
        -- TKT-01: a ticket of the company
        or exists (select 1 from public.tickets x where x.organization_id = p_org and x.company_id = p_id)
        -- RVW-245 (021721): a project of the company (an import makes none)
        or exists (select 1 from public.projects x where x.organization_id = p_org and x.company_id = p_id)
        -- RVW-64 (COL-03): a payment promise on the company, or on one of its documents (its opening balance included)
        or exists (select 1 from public.payment_promises x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.payment_promises x
                     join public.accounting_documents ad on ad.organization_id = x.organization_id and ad.id = x.document_id
                    where x.organization_id = p_org and ad.company_id = p_id)
        -- GAP-12: a company's opening balance recorded outside this import
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.contacts x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.companies x where x.organization_id = p_org and x.parent_company_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- CON-05: someone linked to it, or given a role there, after the import; links of this import's own contacts
        -- (written in a later chunk of it) are not work
        or exists (select 1 from public.contact_companies x where x.organization_id = p_org and x.company_id = p_id
                     and greatest(x.created_at, x.updated_at) > p_since
                     and not exists (select 1 from public.contacts k
                                      where k.organization_id = p_org and k.id = x.contact_id and k.import_job_id = p_job))
        -- SUB-01: a recurring billing of the company
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.company_id = p_id)
        -- EXP-01: an expense naming the company as its supplier
        or exists (select 1 from public.expenses x where x.organization_id = p_org and x.supplier_company_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request whose customer is the company
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null and x.source ->> 'company_id' = p_id::text);
  elsif p_type = 'deal' then
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.orders x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.payments x where x.organization_id = p_org and x.deal_id = p_id)
        -- EXP-01: an expense recorded on the deal
        or exists (select 1 from public.expenses x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.deal_lines x where x.organization_id = p_org and x.deal_id = p_id and x.created_at > p_since)
        or exists (select 1 from public.deal_contacts x where x.organization_id = p_org and x.deal_id = p_id and x.created_at > p_since)
        -- a follow-up deal from outside this import points at it (DEAL-11)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.previous_deal_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- SUB-03: a recurring billing made from the deal
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.deal_id = p_id)
        -- RVW-245 (021721): a project opened from the deal, a stage checklist item ticked on it, or a commission split of it
        -- (an import makes none of them)
        or exists (select 1 from public.projects x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.deal_stage_checks x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.commission_splits x where x.organization_id = p_org and x.deal_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request on the deal
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (x.source ->> 'deal_id' = p_id::text or (x.source ->> 'kind' = 'deal' and x.source ->> 'id' = p_id::text)));
  end if;
  return false;
end;
$function$;

revoke all on function app.import_record_worked(uuid, text, uuid, timestamptz, uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';
