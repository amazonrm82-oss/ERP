-- =============================================================================
-- TKT-05 (owner (1031) א, 28 December 2026): a satisfaction survey when a support ticket closes
-- =============================================================================
-- Owner (1031) א: "סקר על פנייה שהלקוח עצמו פתח, שנשלח פעם אחת בסגירתה, בלי הצעה ובלי קישור חיצוני, הוא חלק מהשירות ולא
-- פרסומת (בשונה מ-NPS תקופתי, 977). טיוטה עד עורך הדין." With the conditions: once per ticket, at its close, on the channel
-- the customer used, no offer or outside link, a score 1..5 and a comment; the wording a DRAFT until the lawyer; the comment
-- removed by a privacy erasure.
--
-- * A business switch, off by default: app.ticket_survey_settings (RLS on, no grants) through public.ticket_survey_settings
--   (members read) and public.ticket_survey_set (owners and admins of a writable business; switching on needs the plan key
--   `tickets`, hint feature:tickets; audited `ticket_survey`).
-- * The type ticket_survey is a SERVICE type (app.service_message_types, reindexing app.jobs_service_due_idx; RVW-76): no
--   marketing envelope, no unsubscribe link, the service consent rule (app.consent_service_blocked: only a blocklist entry or an
--   erasure stops it). Its closed field list is the NPS survey's (first name, business name and phone, {קישור לסקר}, the field
--   reused, filled only by this type's branch with its own page); app.message_notice_template_problem (021781's body) judges it
--   as every service type and ALSO refuses an offer (app.message_offer, as SPD-04's instant reply), so the business's own edit
--   of the wording can never add one; no outside link (the service rule). A person never creates or converts a template of the
--   type: constraint message_templates_ticket_survey_mark ties it to the server-only mark notice_kind 'ticket_survey'. Two DRAFT
--   templates (SMS and email, wording version 'csat-draft-1', = DEFAULT_TICKET_SURVEY_TEMPLATES) seeded once per business and
--   channel the first time a ticket closes with the switch on (app.ticket_survey_template_seeds; a deleted one is not brought
--   back; never past the 50 cap), and their English counterparts as rows 33 and 34 of app.english_notice_texts (HEB-07 strict).
-- * When a ticket enters 'closed' (AFTER trigger tickets_zz_survey, app.ticket_survey_on_close, its own exception block: never
--   fails the close), and only the FIRST time (one app.ticket_survey_requests row per ticket, whatever happens later): with the
--   switch and the key, in a writable business, for a ticket not in the bin whose customer is a live contact, else the lead an
--   automatic path opened it for (a company alone has no person), on the channel the customer used (lead's choice, owner
--   question 1033): email -> email; web (a form) -> email, else SMS; phone -> SMS; whatsapp, in_person and other -> no survey
--   ('channel'; WhatsApp free text needs a person in the 24-hour window, so it waits for the owner). The address must be the
--   record's own (a plain email; for SMS phone_e164 and app.sms_channel_open), not service-blocked, an active sendable template
--   of the customer's language must exist, and a worker must have asked for the channel in the last day. The request row keeps
--   the outcome: queued, or skipped with its reason (shown on the ticket).
-- * The OPS-04 job is message.send with ids only {channel, message_type 'ticket_survey', template_id, contact_id | lead_id,
--   ticket_survey_request_id, event_at = the request's end} (app.job_payload_ok, 021916's body plus the key). The composers'
--   branch (021924's email and 021781's SMS bodies plus one branch and the link line) asks app.ticket_survey_refusal right before
--   sending (the request is this job's, not answered, not past its end, the same customer, the ticket still closed and not in the
--   bin, the switch and the key, the template still the system's marked one, the business's public pages open) and mints the link
--   LAST through app.ticket_survey_link_issue (a new token per lease; only its SHA-256 is kept; the link lives 14 days from then).
-- * The page /f/csat/<token> and its route POST /api/forms/csat/<token> call only public.ticket_survey_public() (the business's
--   display name, logo, colour, built-with, the customer's language, open|answered and, while open, the privacy notice's
--   contact; never an id, a ticket number, its subject or a customer's name) and public.ticket_survey_public_submit() (one score
--   1..5 per link into public.ticket_survey_responses, an optional comment of up to 500 kept apart in
--   public.ticket_survey_comments, cleaned of every control character and app.signup_invisible_class line by line), both
--   service_role only. One not-found rule app.ticket_survey_link_usable (unknown token, past its end, public pages closed, no key,
--   the ticket in the bin, gone, or opened again and not resolved or closed).
--   Limits after the token lookup, before anything else is read: 120 calls per link and 60 per sender (the keyed IP hash, scope
--   csat, re-scoped per link by app.ticket_survey_link_sender, one of 1,024 buckets in app.ticket_survey_link_view_counts, no
--   hash kept) in 10 minutes, page and submit together.
-- * public.ticket_survey_responses (one per ticket; read by whoever reads the ticket; no client writes; not audited: the server
--   writes it once and it keeps its own time) and public.ticket_survey_comments (the comment apart, never audited; emptied by a
--   privacy erasure: app.tickets_erase, 021949's body plus the comments) cascade with the ticket. public.ticket_survey_status
--   (invoker, the ticket read under the caller's RLS) over app.ticket_survey_status_of feeds the ticket's page.
-- * message_templates_notice_kind_check, message_templates_message_type_check and the tie are re-added NOT VALID here and
--   validated in the next file. app.message_types, app.message_type_fields, app.message_notice_template_problem and
--   app.english_notice_texts are 021781's bodies plus the type; app.service_message_types 021776's; app.job_payload_ok 021916's;
--   app.job_reference_columns 021914's plus the request table, and WA-07's app.whatsapp_auto_replies row from 021947.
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
                                                  'deposit_reminder', 'nps_survey', 'ticket_survey')) not valid;
alter table public.message_templates
  drop constraint if exists message_templates_message_type_check,
  add constraint message_templates_message_type_check
    check (message_type in ('meeting_reminder', 'requested_document', 'collection', 'verification_code', 'punch_card_notice', 'instant_reply', 'consent_confirm', 'booking_deposit', 'review_request', 'nps_survey', 'ticket_survey', 'marketing')) not valid;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'message_templates_ticket_survey_mark'
                    and conrelid = 'public.message_templates'::regclass) then
    alter table public.message_templates add constraint message_templates_ticket_survey_mark
      check ((message_type = 'ticket_survey') = (notice_kind is not distinct from 'ticket_survey')) not valid;
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The type: a service type, with the NPS survey's closed field list
-- ----------------------------------------------------------------------------
create or replace function app.message_types() returns text[]
language sql immutable
set search_path = ''
as $$ select array['meeting_reminder', 'requested_document', 'collection', 'verification_code', 'punch_card_notice', 'instant_reply', 'consent_confirm', 'booking_deposit', 'review_request', 'nps_survey', 'ticket_survey', 'marketing']::text[] $$;

revoke all on function app.message_types() from public, anon, authenticated;

-- 021776's list plus ticket_survey (mirrored by SERVICE_MESSAGE_TYPES)
create or replace function app.service_message_types() returns text[]
language sql immutable
set search_path = ''
as $$ select array['meeting_reminder', 'requested_document', 'collection', 'verification_code', 'punch_card_notice', 'instant_reply', 'consent_confirm', 'booking_deposit', 'ticket_survey']::text[] $$;
revoke all on function app.service_message_types() from public, anon, authenticated;
-- RVW-76: the partial index folds the service list into its predicate when it is built
reindex index app.jobs_service_due_idx;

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
    -- TKT-05 (owner (1031) א): the satisfaction survey of a closed ticket (a SERVICE type): the business signs it; the answer
    -- page only through its field
    when 'ticket_survey' then array['שם פרטי', 'שם העסק', 'טלפון העסק', 'קישור לסקר']::text[]
  end
$function$;

revoke all on function app.message_type_fields(text) from public, anon, authenticated;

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
  -- TKT-05 (owner (1031) א): nor the ticket's satisfaction survey ("בלי הצעה")
  if p_message_type in ('instant_reply', 'ticket_survey') and app.message_offer(v_text) then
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
-- The answers (public: shown on the ticket and the customer card) and the comment apart
-- ----------------------------------------------------------------------------
create table if not exists public.ticket_survey_responses (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  ticket_id        uuid not null,
  score            smallint not null check (score between 1 and 5),
  responded_at     timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, ticket_id),
  constraint ticket_survey_responses_ticket_fk foreign key (organization_id, ticket_id)
    references public.tickets (organization_id, id) on delete cascade
);
comment on table public.ticket_survey_responses is 'TKT-05 (owner (1031) א): the customer''s satisfaction score (1..5) on a closed ticket, written once by the answer page';
alter table public.ticket_survey_responses enable row level security;
revoke all on public.ticket_survey_responses from anon, authenticated;
grant select on public.ticket_survey_responses to authenticated;

create table if not exists public.ticket_survey_comments (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  response_id      uuid not null,
  -- emptied by a privacy erasure (erased_at then set)
  comment          text check (comment is null or char_length(comment) between 1 and 500),
  erased_at        timestamptz,
  created_at       timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, response_id),
  constraint ticket_survey_comments_response_fk foreign key (organization_id, response_id)
    references public.ticket_survey_responses (organization_id, id) on delete cascade
);
comment on table public.ticket_survey_comments is 'TKT-05 (owner (1031) א): the customer''s optional comment on the satisfaction survey, apart from the score; never audited';
alter table public.ticket_survey_comments enable row level security;
revoke all on public.ticket_survey_comments from anon, authenticated;
grant select on public.ticket_survey_comments to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_survey_responses'
                    and policyname = 'ticket_survey_responses_select') then
    -- read by whoever reads the ticket, through the caller's own RLS (the tickets policies)
    create policy ticket_survey_responses_select on public.ticket_survey_responses for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.tickets t
                          where t.organization_id = ticket_survey_responses.organization_id
                            and t.id = ticket_survey_responses.ticket_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_survey_comments'
                    and policyname = 'ticket_survey_comments_select') then
    create policy ticket_survey_comments_select on public.ticket_survey_comments for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.ticket_survey_responses r
                          where r.organization_id = ticket_survey_comments.organization_id
                            and r.id = ticket_survey_comments.response_id));
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The switch, the surveys sent, their links and counters (schema app, RLS on, no grants)
-- ----------------------------------------------------------------------------
create table if not exists app.ticket_survey_settings (
  organization_id  uuid primary key references public.organizations (id) on delete cascade,
  enabled          boolean not null default false,
  updated_by       uuid references auth.users (id) on delete set null,
  updated_at       timestamptz not null default now()
);
alter table app.ticket_survey_settings enable row level security;
revoke all on app.ticket_survey_settings from public, anon, authenticated, service_role;

create table if not exists app.ticket_survey_requests (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete cascade,
  ticket_id          uuid not null,
  contact_id         uuid,
  lead_id            uuid,
  -- queued: a message was queued; skipped: none (skip_reason says why)
  outcome            text not null check (outcome in ('queued', 'skipped')),
  skip_reason        text check (skip_reason is null or skip_reason ~ '^[a-z_]{1,40}$'),
  channel            text check (channel is null or channel in ('email', 'sms')),
  template_id        uuid,
  job_id             uuid,
  -- the SHA-256 of the link's token, set when the composer mints it (a new token per lease)
  token_hash         text unique,
  link_issued_at     timestamptz,
  created_at         timestamptz not null default now(),
  -- 14 days from the close, then 14 days from when the link is minted
  expires_at         timestamptz not null default now() + interval '14 days',
  answered_at        timestamptz,
  response_id        uuid,
  window_started_at  timestamptz,
  window_count       integer not null default 0,
  unique (organization_id, id),
  unique (organization_id, ticket_id),
  -- a purge of the person sets its column null (the request then refuses at send time: customer_changed)
  constraint ticket_survey_requests_shape check ((outcome = 'queued') = (skip_reason is null)
                                                 and (outcome = 'skipped' or channel is not null)
                                                 and num_nonnulls(contact_id, lead_id) <= 1),
  constraint ticket_survey_requests_ticket_fk foreign key (organization_id, ticket_id)
    references public.tickets (organization_id, id) on delete cascade,
  constraint ticket_survey_requests_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete set null (contact_id),
  constraint ticket_survey_requests_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete set null (lead_id),
  constraint ticket_survey_requests_response_fk foreign key (organization_id, response_id)
    references public.ticket_survey_responses (organization_id, id) on delete set null (response_id)
);
create index if not exists ticket_survey_requests_contact_idx on app.ticket_survey_requests (organization_id, contact_id);
create index if not exists ticket_survey_requests_lead_idx on app.ticket_survey_requests (organization_id, lead_id);
create index if not exists ticket_survey_requests_response_idx on app.ticket_survey_requests (organization_id, response_id);
create index if not exists ticket_survey_requests_job_idx on app.ticket_survey_requests (job_id) where job_id is not null;
alter table app.ticket_survey_requests enable row level security;
revoke all on app.ticket_survey_requests from public, anon, authenticated, service_role;

create table if not exists app.ticket_survey_link_view_counts (
  request_id    uuid not null references app.ticket_survey_requests (id) on delete cascade,
  bucket        integer not null check (bucket between 0 and 1023),
  window_start  timestamptz not null,
  views         integer not null,
  primary key (request_id, bucket)
);
alter table app.ticket_survey_link_view_counts enable row level security;
revoke all on app.ticket_survey_link_view_counts from public, anon, authenticated, service_role;

create table if not exists app.ticket_survey_template_seeds (
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  channel          text not null check (channel in ('email', 'sms')),
  seeded_at        timestamptz not null default now(),
  primary key (organization_id, channel)
);
alter table app.ticket_survey_template_seeds enable row level security;
revoke all on app.ticket_survey_template_seeds from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The switch (off by default)
-- ----------------------------------------------------------------------------
create or replace function public.ticket_survey_settings(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not app.is_member(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'in_plan', coalesce(app.org_has_feature(p_org, 'tickets'), false),
    'enabled', coalesce((select s.enabled from app.ticket_survey_settings s where s.organization_id = p_org), false));
end;
$$;
revoke all on function public.ticket_survey_settings(uuid) from public, anon;
grant execute on function public.ticket_survey_settings(uuid) to authenticated;

create or replace function public.ticket_survey_set(p_org uuid, p_enabled boolean) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_enabled is null then
    raise exception 'unknown action' using errcode = '22023';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if p_enabled and not app.org_has_feature(p_org, 'tickets') then
    raise exception 'support tickets are not in this plan' using errcode = 'P0001', hint = 'feature:tickets';
  end if;
  insert into app.ticket_survey_settings as s (organization_id, enabled, updated_by, updated_at)
  values (p_org, p_enabled, auth.uid(), now())
  on conflict (organization_id) do update set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now();
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'ticket_survey', 'organizations', p_org, jsonb_build_object('enabled', p_enabled));
  return public.ticket_survey_settings(p_org);
end;
$$;
revoke all on function public.ticket_survey_set(uuid, boolean) from public, anon;
grant execute on function public.ticket_survey_set(uuid, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- The DRAFT templates (= DEFAULT_TICKET_SURVEY_TEMPLATES)
-- ----------------------------------------------------------------------------
create or replace function app.seed_ticket_survey_templates(p_org uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_channel text;
  v_name text;
  v_sms_body constant text := 'שלום {שם פרטי}, הפנייה שלך אצל {שם העסק} נסגרה. איך היה הטיפול? נשמח לדירוג קצר מ-1 עד 5: {קישור לסקר}';
  v_email_body constant text := 'שלום {שם פרטי}, הפנייה שלך אצל {שם העסק} נסגרה. נשמח לדעת איך היה הטיפול: דירוג קצר מ-1 עד 5, ואם תרצו, כמה מילים: {קישור לסקר}. לשאלות: {טלפון העסק}';
  -- RVW-190's rule: the templates are the server's, not the person's whose close woke the seed
  v_claims text;
  v_claim_sub text;
begin
  if p_org is null then
    return;
  end if;
  if not exists (select 1 from unnest(array['sms', 'email']) c
                  where not exists (select 1 from app.ticket_survey_template_seeds s where s.organization_id = p_org and s.channel = c)) then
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
    continue when exists (select 1 from app.ticket_survey_template_seeds s
                           where s.organization_id = p_org and s.channel = v_channel);
    -- a marked template the business already holds counts as seeded
    if exists (select 1 from public.message_templates t
                where t.organization_id = p_org and t.notice_kind = 'ticket_survey' and t.channel = v_channel) then
      insert into app.ticket_survey_template_seeds (organization_id, channel) values (p_org, v_channel)
      on conflict do nothing;
      continue;
    end if;
    v_name := case v_channel when 'email' then 'סקר שביעות רצון מפנייה (אימייל)' else 'סקר שביעות רצון מפנייה (SMS)' end;
    -- the cap's own lock (app.message_templates_cap), the count judged under it
    perform pg_advisory_xact_lock(hashtextextended('message_templates:' || p_org::text, 0));
    continue when (select count(*) from public.message_templates t where t.organization_id = p_org) >= 50;
    continue when exists (select 1 from public.message_templates t where t.organization_id = p_org and lower(t.name) = lower(v_name));
    begin
      insert into public.message_templates (organization_id, name, channel, message_type, subject, body, notice_kind, wording_version)
      values (p_org, v_name, v_channel, 'ticket_survey',
              case when v_channel = 'email' then 'איך היה הטיפול בפנייה שלך?' end,
              case when v_channel = 'email' then v_email_body else v_sms_body end, 'ticket_survey', 'csat-draft-1');
      insert into app.ticket_survey_template_seeds (organization_id, channel) values (p_org, v_channel)
      on conflict do nothing;
    exception when others then
      raise warning 'ticket survey template not seeded for business % (SQLSTATE %)', p_org, sqlstate;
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
revoke all on function app.seed_ticket_survey_templates(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- At the close: one request per ticket, queued or skipped with its reason
-- ----------------------------------------------------------------------------
create or replace function app.ticket_survey_queue(p_ticket public.tickets) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_ticket.organization_id;
  v_contact public.contacts;
  v_lead public.leads;
  v_email text;
  v_phone text;
  v_preferred text;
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
  v_reason text;
  v_request app.ticket_survey_requests;
  v_job uuid;
begin
  if not coalesce((select s.enabled from app.ticket_survey_settings s where s.organization_id = v_org), false) then
    return 'off';
  end if;
  -- once per ticket, whatever happens later (taken under the ticket's own row, which the close holds)
  if exists (select 1 from app.ticket_survey_requests r where r.organization_id = v_org and r.ticket_id = p_ticket.id) then
    return 'exists';
  end if;
  if not coalesce(app.org_has_feature(v_org, 'tickets'), false) or not coalesce(app.org_writable(v_org), false) then
    return 'off';
  end if;
  -- the person the ticket is for: its live contact, else the lead an automatic path opened it for
  if p_ticket.contact_id is not null then
    select * into v_contact from public.contacts c
     where c.organization_id = v_org and c.id = p_ticket.contact_id and c.deleted_at is null for key share;
    v_email := v_contact.email;
    v_phone := v_contact.phone_e164;
    v_preferred := v_contact.preferred_channel;
  elsif p_ticket.lead_id is not null then
    select * into v_lead from public.leads l
     where l.organization_id = v_org and l.id = p_ticket.lead_id and l.deleted_at is null for key share;
    v_email := v_lead.email;
    v_phone := v_lead.phone_e164;
    v_preferred := v_lead.preferred_channel;
  end if;
  if v_contact.id is null and v_lead.id is null then
    v_reason := 'no_customer';
  else
    -- the channel the customer used (lead's choice, owner question 1033)
    v_channels := case p_ticket.channel
      when 'email' then array['email']
      when 'phone' then array['sms']
      when 'web' then case when v_preferred = 'sms' then array['sms', 'email'] else array['email', 'sms'] end
      else array[]::text[] end;
    if cardinality(v_channels) = 0 then
      v_reason := 'channel';
    end if;
  end if;
  if v_reason is null then
    v_locale := app.customer_locale(v_org, v_contact.id, v_lead.id);
    perform app.seed_ticket_survey_templates(v_org);
    foreach v_channel in array v_channels loop
      if v_channel = 'email' then
        v_address := nullif(btrim(coalesce(v_email, '')), '');
        continue when v_address is null or not coalesce(app.email_address_ok(v_address), false);
      else
        v_address := nullif(btrim(coalesce(v_phone, '')), '');
        continue when v_address is null or not coalesce(app.sms_channel_open(v_org), false);
      end if;
      v_had_address := true;
      -- a service message (owner (1031) א): only a blocklist entry or an erasure stops it (judged again at send time)
      v_on := app.consent_service_blocked(v_org, v_channel, v_address);
      continue when v_on is null or v_on;
      v_had_consent := true;
      -- HEB-07 strict: an English customer gets only an English template, seeded when first needed
      if v_locale = 'en' then
        perform app.seed_english_notice_templates(v_org, 'ticket_survey', v_channel, true);
      end if;
      select t.id into v_template from public.message_templates t
       where t.organization_id = v_org and t.notice_kind = 'ticket_survey' and t.message_type = 'ticket_survey'
         and t.channel = v_channel and t.is_active
         and app.template_locale_ok(t.locale, v_locale)
         and app.message_template_sendable(v_org, t.id) is null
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
      v_reason := case when not v_had_address then 'no_address'
                       when not v_had_consent then 'blocked'
                       when v_english_gap then 'no_english_template'
                       else 'no_template' end;
    elsif not coalesce(app.message_channel_asked(v_chosen), false) then
      -- no worker asked for the channel in the last day: nothing would send it
      v_reason := 'unavailable';
    end if;
  end if;
  if v_reason is not null then
    insert into app.ticket_survey_requests (organization_id, ticket_id, outcome, skip_reason)
    values (v_org, p_ticket.id, 'skipped', v_reason)
    on conflict (organization_id, ticket_id) do nothing;
    return v_reason;
  end if;
  insert into app.ticket_survey_requests (organization_id, ticket_id, contact_id, lead_id, outcome, channel, template_id)
  values (v_org, p_ticket.id, v_contact.id, case when v_contact.id is null then v_lead.id end, 'queued', v_chosen, v_chosen_template)
  on conflict (organization_id, ticket_id) do nothing
  returning * into v_request;
  if v_request.id is null then
    return 'exists';
  end if;
  v_job := app.enqueue_job(v_org, 'message.send', jsonb_build_object(
    'channel', v_chosen,
    'message_type', 'ticket_survey',
    'template_id', v_chosen_template,
    'ticket_survey_request_id', v_request.id,
    'event_at', to_char(v_request.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
    || case when v_contact.id is not null then jsonb_build_object('contact_id', v_contact.id)
            else jsonb_build_object('lead_id', v_lead.id) end);
  update app.ticket_survey_requests r set job_id = v_job where r.id = v_request.id;
  return 'queued';
end;
$$;
revoke all on function app.ticket_survey_queue(public.tickets) from public, anon, authenticated, service_role;

create or replace function app.ticket_survey_on_close() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  begin
    perform app.ticket_survey_queue(new);
  exception
    when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then raise;
    when others then raise warning 'ticket survey for business % not queued (SQLSTATE %)', new.organization_id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.ticket_survey_on_close() from public, anon, authenticated, service_role;

create or replace trigger tickets_zz_survey after update of status on public.tickets
  for each row
  when (new.status = 'closed' and old.status <> 'closed' and new.deleted_at is null)
  execute function app.ticket_survey_on_close();

-- ----------------------------------------------------------------------------
-- The composers' rule and the link (minted last)
-- ----------------------------------------------------------------------------
create or replace function app.ticket_survey_refusal(p_org uuid, p_job app.jobs, p_lead uuid, p_contact uuid,
                                                     p_template public.message_templates)
returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_request app.ticket_survey_requests;
  v_ticket public.tickets;
begin
  select * into v_request from app.ticket_survey_requests r
   where r.organization_id = p_org and r.job_id = p_job.id and r.id::text = (p_job.payload ->> 'ticket_survey_request_id');
  if v_request.id is null or v_request.outcome <> 'queued' or v_request.channel is distinct from (p_job.payload ->> 'channel') then
    return 'request_changed';
  end if;
  if v_request.contact_id is distinct from p_contact or v_request.lead_id is distinct from p_lead then
    return 'customer_changed';
  end if;
  if v_request.answered_at is not null then
    return 'survey_answered';
  end if;
  if v_request.expires_at <= now() then
    return 'survey_expired';
  end if;
  select * into v_ticket from public.tickets t where t.organization_id = p_org and t.id = v_request.ticket_id;
  if v_ticket.id is null or v_ticket.deleted_at is not null or v_ticket.status <> 'closed' then
    return 'ticket_reopened';
  end if;
  if p_template.notice_kind is distinct from 'ticket_survey' or p_template.message_type is distinct from 'ticket_survey' then
    return 'template_changed';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'tickets'), false)
     or not coalesce((select s.enabled from app.ticket_survey_settings s where s.organization_id = p_org), false) then
    return 'feature_off';
  end if;
  if not coalesce(app.org_public_pages_open(p_org), false) then
    return 'survey_pages_closed';
  end if;
  return null;
end;
$$;
revoke all on function app.ticket_survey_refusal(uuid, app.jobs, uuid, uuid, public.message_templates) from public, anon, authenticated, service_role;

create or replace function app.ticket_survey_link_issue(p_org uuid, p_job uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_request app.ticket_survey_requests;
  v_token text;
begin
  select * into v_request from app.ticket_survey_requests r where r.organization_id = p_org and r.job_id = p_job for update;
  if v_request.id is null or v_request.answered_at is not null or v_request.expires_at <= now() then
    return null;
  end if;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  update app.ticket_survey_requests r
     set token_hash = encode(sha256(convert_to(v_token, 'UTF8')), 'hex'),
         link_issued_at = now(),
         expires_at = now() + interval '14 days'
   where r.id = v_request.id;
  return v_token;
end;
$$;
revoke all on function app.ticket_survey_link_issue(uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The page (hard rule 5's pattern): one not-found rule, the limits after the lookup
-- ----------------------------------------------------------------------------
create or replace function app.ticket_survey_link_sender(p_request uuid, p_hash text) returns text
language sql immutable
set search_path = ''
as $$
  select case when p_hash is null or p_request is null then null
              else encode(sha256(convert_to('csat:' || p_request::text || ':' || p_hash, 'UTF8')), 'hex') end
$$;
revoke all on function app.ticket_survey_link_sender(uuid, text) from public, anon, authenticated, service_role;

-- The one rule for a link (an answered link still answers 'answered' while this holds)
create or replace function app.ticket_survey_link_usable(p_request app.ticket_survey_requests) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_request.id is not null
     and p_request.token_hash is not null
     and p_request.expires_at > now()
     and coalesce(app.org_public_pages_open(p_request.organization_id), false)
     and coalesce(app.org_has_feature(p_request.organization_id, 'tickets'), false)
     and exists (select 1 from public.tickets t
                  where t.organization_id = p_request.organization_id and t.id = p_request.ticket_id and t.deleted_at is null
                    -- review (LOW): a ticket opened again answers not found until it is resolved or closed again
                    and t.status in ('resolved', 'closed'))
$$;
revoke all on function app.ticket_survey_link_usable(app.ticket_survey_requests) from public, anon, authenticated, service_role;

create or replace function app.ticket_survey_link_take(p_token text, p_ip_hash text,
                                                       out request app.ticket_survey_requests, out verdict text)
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
  select * into request from app.ticket_survey_requests r where r.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if not coalesce(app.ticket_survey_link_usable(request), false) then
    raise exception 'link not found' using errcode = 'P0002';
  end if;
  -- 120 calls per link in 10 minutes, counted before anything else is read
  update app.ticket_survey_requests r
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
    v_bucket := ((hashtextextended(app.ticket_survey_link_sender(request.id, p_ip_hash), 0) % 1024) + 1024) % 1024;
    insert into app.ticket_survey_link_view_counts as vc (request_id, bucket, window_start, views)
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
revoke all on function app.ticket_survey_link_take(text, text) from public, anon, authenticated, service_role;

-- The business's display fields only (never an id, a ticket's number or subject, or a person's name), and the customer's language
create or replace function app.ticket_survey_public_business(p_request app.ticket_survey_requests) returns jsonb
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
    'locale', app.customer_locale(p_request.organization_id, p_request.contact_id, p_request.lead_id));
end;
$$;
revoke all on function app.ticket_survey_public_business(app.ticket_survey_requests) from public, anon, authenticated, service_role;

create or replace function public.ticket_survey_public(p_token text, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_take record;
begin
  v_take := app.ticket_survey_link_take(p_token, p_ip_hash);
  if v_take.verdict = 'rate' then
    return jsonb_build_object('rate_limited', true);
  end if;
  if v_take.verdict = 'answered' then
    return jsonb_build_object('status', 'answered') || app.ticket_survey_public_business(v_take.request);
  end if;
  -- LEGAL-2 (4): the business's display name and contact for the privacy notice under the form (section 11)
  return jsonb_build_object('status', 'open', 'notice', app.privacy_notice_contact((v_take.request).organization_id))
         || app.ticket_survey_public_business(v_take.request);
end;
$$;
revoke all on function public.ticket_survey_public(text, text) from public, anon, authenticated;
grant execute on function public.ticket_survey_public(text, text) to service_role;

create or replace function public.ticket_survey_public_submit(p_token text, p_ip_hash text default null, p_score integer default null,
                                                              p_comment text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_take record;
  v_request app.ticket_survey_requests;
  v_comment text;
  v_response uuid;
begin
  v_take := app.ticket_survey_link_take(p_token, p_ip_hash);
  if v_take.verdict = 'rate' then
    return jsonb_build_object('rate_limited', true);
  end if;
  -- one answer per link: the request taken under its lock, judged again
  select * into v_request from app.ticket_survey_requests r where r.id = (v_take.request).id for update;
  if not coalesce(app.ticket_survey_link_usable(v_request), false) then
    raise exception 'link not found' using errcode = 'P0002';
  end if;
  if v_request.answered_at is not null then
    return jsonb_build_object('status', 'answered');
  end if;
  if p_score is null or p_score < 1 or p_score > 5 then
    return jsonb_build_object('status', 'invalid', 'field', 'score');
  end if;
  -- the comment: every control character (review, LOW) and the project's invisible class removed line by line (a line break
  -- kept), trimmed, empty = none
  v_comment := nullif(btrim(array_to_string(array(
    select regexp_replace(regexp_replace(u.l, '[[:cntrl:]]', '', 'g'), app.signup_invisible_class(), '', 'g')
      from unnest(string_to_array(replace(replace(coalesce(p_comment, ''), chr(13) || chr(10), chr(10)), chr(13), chr(10)), chr(10)))
           with ordinality as u(l, n)
     order by u.n), chr(10)), ' ' || chr(10)), '');
  if v_comment is not null and char_length(v_comment) > 500 then
    return jsonb_build_object('status', 'invalid', 'field', 'comment');
  end if;
  insert into public.ticket_survey_responses (organization_id, ticket_id, score)
  values (v_request.organization_id, v_request.ticket_id, p_score)
  on conflict (organization_id, ticket_id) do nothing
  returning id into v_response;
  if v_response is null then
    -- the ticket was answered through an earlier link (never twice)
    update app.ticket_survey_requests r set answered_at = now() where r.id = v_request.id;
    return jsonb_build_object('status', 'answered');
  end if;
  if v_comment is not null then
    insert into public.ticket_survey_comments (organization_id, response_id, comment)
    values (v_request.organization_id, v_response, v_comment);
  end if;
  update app.ticket_survey_requests r set answered_at = now(), response_id = v_response where r.id = v_request.id;
  return jsonb_build_object('status', 'saved');
end;
$$;
revoke all on function public.ticket_survey_public_submit(text, text, integer, text) from public, anon, authenticated;
grant execute on function public.ticket_survey_public_submit(text, text, integer, text) to service_role;
alter function public.ticket_survey_public_submit(text, text, integer, text) set statement_timeout = '60s';

-- ----------------------------------------------------------------------------
-- The ticket's page: what happened to the survey (the ticket read under the caller's own RLS first)
-- ----------------------------------------------------------------------------
create or replace function app.ticket_survey_status_of(p_org uuid, p_ticket uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_request app.ticket_survey_requests;
  v_job_status text;
begin
  if not app.is_member(p_org) then
    return null;
  end if;
  select * into v_request from app.ticket_survey_requests r where r.organization_id = p_org and r.ticket_id = p_ticket;
  if v_request.id is null then
    return jsonb_build_object('state', 'none');
  end if;
  if v_request.outcome = 'skipped' then
    return jsonb_build_object('state', 'skipped', 'reason', v_request.skip_reason, 'at', v_request.created_at);
  end if;
  if v_request.answered_at is not null then
    return jsonb_build_object('state', 'answered', 'channel', v_request.channel, 'at', v_request.answered_at);
  end if;
  select j.status::text into v_job_status from app.jobs j where j.id = v_request.job_id;
  return jsonb_build_object('state', case when v_job_status = 'done' then 'sent'
                                          when v_job_status in ('queued', 'running', 'failed') then 'queued'
                                          else 'not_sent' end,
                            'channel', v_request.channel, 'at', v_request.created_at);
end;
$$;
revoke all on function app.ticket_survey_status_of(uuid, uuid) from public, anon, authenticated, service_role;
-- for the invoker wrapper below only (schema app is not in the API; it answers members only, the wrapper reads the ticket)
grant execute on function app.ticket_survey_status_of(uuid, uuid) to authenticated;

create or replace function public.ticket_survey_status(p_org uuid, p_ticket uuid) returns jsonb
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform 1 from public.tickets t where t.organization_id = p_org and t.id = p_ticket;
  if not found then
    return null;
  end if;
  return app.ticket_survey_status_of(p_org, p_ticket);
end;
$$;
revoke all on function public.ticket_survey_status(uuid, uuid) from public, anon;
grant execute on function public.ticket_survey_status(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The job's payload: 021916's body plus ticket_survey_request_id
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
                               'booking_deposit_id', 'nps_request_id', 'ticket_survey_request_id',
                               'sequence_id', 'sequence_enrollment_id', 'sequence_step', 'subject_variant'))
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
      -- TKT-05 (owner (1031) א): the ticket's satisfaction survey a message is (the composers re-read its request row and mint
      -- the link); type ticket_survey only and always with it, to the ticket's contact or lead, by email or SMS, with no files,
      -- person, rule, button, deal, sender check or other subject
      and (not (p_payload ? 'ticket_survey_request_id')
           or (jsonb_typeof(p_payload -> 'ticket_survey_request_id') = 'string'
               and (p_payload ->> 'ticket_survey_request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'ticket_survey'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id', 'signature_document_id',
                                           'collection_document_id', 'form_submission_id', 'review_request_id', 'punch_card_id',
                                           'meeting_id', 'quote_id', 'document_id', 'recurring_charge_id', 'consent_confirmation_id',
                                           'campaign_id', 'campaign_recipient_id', 'booking_deposit_id', 'nps_request_id',
                                           'sequence_id', 'sequence_enrollment_id', 'sequence_step', 'subject_variant'])))
      and ((p_payload ->> 'message_type') is distinct from 'ticket_survey' or p_payload ? 'ticket_survey_request_id')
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
      -- CMP-05: the subject test's variant: only 'b', on a campaign's email
      and (not (p_payload ? 'subject_variant')
           or (p_payload -> 'subject_variant' = '"b"'::jsonb and p_payload ? 'campaign_id'
               and (p_payload ->> 'channel') is not distinct from 'email'))
      -- CMP-04: a sequence's message names its sequence, its enrollment and the step, all or none (the send check re-reads
      -- them, app.sequence_job_refusal); marketing only, never with a campaign's ids or any other subject
      and ((p_payload ? 'sequence_id') = (p_payload ? 'sequence_enrollment_id'))
      and ((p_payload ? 'sequence_id') = (p_payload ? 'sequence_step'))
      and (not (p_payload ? 'sequence_id')
           or (jsonb_typeof(p_payload -> 'sequence_id') = 'string'
               and (p_payload ->> 'sequence_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and jsonb_typeof(p_payload -> 'sequence_enrollment_id') = 'string'
               and (p_payload ->> 'sequence_enrollment_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and jsonb_typeof(p_payload -> 'sequence_step') = 'number'
               and (p_payload ->> 'sequence_step') ~ '^[0-9]{1,2}$' and (p_payload ->> 'sequence_step')::integer < 20
               and (p_payload ->> 'message_type') is not distinct from 'marketing'
               and not (p_payload ?| array['campaign_id', 'campaign_recipient_id', 'deal_id', 'file_ids', 'library_file_ids',
                                           'reply_to_user_id', 'sent_by_user_id', 'automation_id', 'pressed_by_user_id',
                                           'sender_check_id', 'signature_document_id', 'collection_document_id',
                                           'form_submission_id', 'review_request_id', 'punch_card_id', 'meeting_id', 'quote_id',
                                           'document_id', 'recurring_charge_id', 'consent_confirmation_id', 'event_at',
                                           'booking_deposit_id', 'nps_request_id', 'ticket_survey_request_id'])))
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

-- 021914's list plus the survey requests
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
    ('app.ticket_survey_requests', 'job_id'),
    ('app.sms_balance_movements', 'job_id'),
    ('app.whatsapp_auto_replies', 'job_id'),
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
    ('app.whatsapp_balance_movements', 'ref_id'),
    -- CMP-04: the messages a sequence enrollment queued (an array; app.jobs_unreferenced reads it with @>)
    ('public.sequence_enrollments', 'job_ids')
$function$;

revoke all on function app.job_reference_columns() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The composers: 021924's email body and 021781's SMS body plus the survey's branch and link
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
  -- CMP-05: the template's blocks filled, and the subject test's second subject
  v_blocks jsonb;
  v_block jsonb;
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
  elsif v_type = 'ticket_survey' then
    -- TKT-05 (owner (1031) א): the satisfaction survey of a closed ticket (a SERVICE message: no envelope, no unsubscribe
    -- link); the one rule decides (app.ticket_survey_refusal), the answer page's link is minted last
    v_problem := app.ticket_survey_refusal(v_org.id, v_job, v_lead, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    v_links := jsonb_build_object('קישור לסקר', '/f/csat/');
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
  -- CMP-05: a 'b' message of a campaign's subject test goes with the campaign's second subject (judged below like the
  -- template's: filled, enveloped, one line, 255 at most)
  if (v_job.payload ->> 'subject_variant') = 'b' then
    select c.subject_b into v_subject from public.campaigns c
     where c.organization_id = v_org.id and c.id::text = (v_job.payload ->> 'campaign_id') and c.channel = 'email';
    if v_subject is null then
      return jsonb_build_object('refused', 'campaign_changed');
    end if;
  end if;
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

  -- CMP-05 review 8: a marketing template's button links are refused while the platform's outside-link switch holds the
  -- business, before any link is minted (the blocks themselves are filled below)
  -- delta review 5: only while the blocks are used (well formed and in step with the body), as below
  if v_type = 'marketing' and v_template.email_blocks is not null
     and app.email_blocks_problem(v_template.email_blocks) is null
     and v_template.body = app.email_blocks_text(v_template.email_blocks)
     and exists (select 1 from jsonb_array_elements(v_template.email_blocks) b where b ->> 'type' = 'button')
     and coalesce(app.qr_external_off(v_org.id), true) then
    return jsonb_build_object('refused', 'link_blocked');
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
    -- TKT-05: the ticket's satisfaction survey takes its own page's link
    v_link_token := case when v_type = 'ticket_survey' then app.ticket_survey_link_issue(v_org.id, v_job.id)
                         else app.nps_survey_link_issue(v_org.id, v_job.id) end;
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
  -- CMP-05: a marketing template's blocks, each filled with the same values as the body (the body is their text); the
  -- button links are listed as clickable, never while the platform's outside-link switch holds the business
  if v_type = 'marketing' and v_template.email_blocks is not null
     and app.email_blocks_problem(v_template.email_blocks) is null
     and v_template.body = app.email_blocks_text(v_template.email_blocks) then
    v_blocks := '[]'::jsonb;
    for v_block in select e from jsonb_array_elements(v_template.email_blocks) e loop
      if v_block ->> 'type' in ('heading', 'text') then
        v_blocks := v_blocks || jsonb_build_array(jsonb_build_object('type', v_block ->> 'type',
                                                                     'text', app.sms_fill(v_block ->> 'text', v_values, v_gender)));
      elsif v_block ->> 'type' = 'button' then
        v_blocks := v_blocks || jsonb_build_array(jsonb_build_object('type', 'button',
                                                                     'label', app.sms_fill(v_block ->> 'label', v_values, v_gender),
                                                                     'url', v_block ->> 'url'));
        v_link_urls := v_link_urls || to_jsonb(v_block ->> 'url');
      else
        v_blocks := v_blocks || jsonb_build_array(jsonb_build_object('type', 'divider'));
      end if;
    end loop;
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
                            'brand_color', case when v_org.brand_color ~ '^#[0-9a-f]{6}$' then v_org.brand_color end)
         -- CMP-05: the filled blocks (a marketing template with blocks only); the worker draws the HTML part from them
         || case when v_blocks is not null then jsonb_build_object('blocks', v_blocks) else '{}'::jsonb end;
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
  elsif v_type = 'ticket_survey' then
    -- TKT-05 (owner (1031) א): the satisfaction survey of a closed ticket (a SERVICE message: no envelope, no unsubscribe
    -- link); the one rule decides (app.ticket_survey_refusal), the answer page's link is minted last
    v_problem := app.ticket_survey_refusal(v_org.id, v_job, v_lead, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    v_links := jsonb_build_object('קישור לסקר', '/f/csat/');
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
    -- TKT-05: the ticket's satisfaction survey takes its own page's link
    v_link_token := case when v_type = 'ticket_survey' then app.ticket_survey_link_issue(v_org.id, v_job.id)
                         else app.nps_survey_link_issue(v_org.id, v_job.id) end;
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

-- 021781's rows plus the survey's English counterparts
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
        'Hello {שם פרטי}, how likely are you to recommend {שם העסק} to a friend or colleague? We would be grateful for a half-minute rating from 0 to 10, and a few words if you like: {קישור לסקר}. Questions: {טלפון העסק}'),
    -- TKT-05 (owner (1031) א): the ticket's satisfaction survey (a service type)
    (33, 'ticket_survey', 'sms', 'ticket_survey', 'סקר שביעות רצון מפנייה (SMS, אנגלית)', null::text,
        'Hello {שם פרטי}, your request with {שם העסק} was closed. How was our handling? A quick rating from 1 to 5: {קישור לסקר}'),
    (34, 'ticket_survey', 'email', 'ticket_survey', 'סקר שביעות רצון מפנייה (אימייל, אנגלית)', 'How did we handle your request?',
        'Hello {שם פרטי}, your request with {שם העסק} was closed. We would like to know how our handling was: a quick rating from 1 to 5, and a few words if you like: {קישור לסקר}. Questions: {טלפון העסק}')
  ) as d(n, notice_kind, channel, message_type, name, subject, body)
$function$;

revoke all on function app.english_notice_texts() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- A privacy erasure: 021949's body plus the survey comments
-- ----------------------------------------------------------------------------
create or replace function app.tickets_erase(p_org uuid, p_type text, p_id uuid) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_col text := case p_type when 'contacts' then 'contact_id' when 'companies' then 'company_id'
                            -- TKT-02 (021949): a ticket an automatic path opened on a lead
                            when 'leads' then 'lead_id' end;
  v_ids uuid[];
  v_count integer := 0;
  v_more integer;
begin
  if v_col is null then
    return 0;
  end if;
  -- the live tickets that named the record, and every ticket (deleted ones too) whose entries name it
  select coalesce(array_agg(distinct x.id), '{}') into v_ids
    from (
      select t.id from public.tickets t
       where t.organization_id = p_org
         and (case p_type when 'contacts' then t.contact_id = p_id or t.former_contact_id = p_id
                          when 'leads' then t.lead_id = p_id or t.former_lead_id = p_id
                          else t.company_id = p_id or t.former_company_id = p_id end)
      union
      select a.entity_id from public.audit_log a
       where a.organization_id = p_org and a.entity_type = 'tickets' and a.entity_id is not null
         and (a.changes ->> v_col = p_id::text or a.changes -> v_col ->> 'old' = p_id::text
              or a.changes -> v_col ->> 'new' = p_id::text)
    ) x;
  if cardinality(v_ids) = 0 then
    return 0;
  end if;
  -- TKT review 2 (021694): the server's write, also in a business without the tickets key (app.tickets_key_guard)
  perform set_config('app.ticket_server', 'on', true);
  update public.tickets t
     set subject = 'פנייה (פרטי הלקוח נמחקו)', description = null
   where t.organization_id = p_org and t.id = any (v_ids)
     and (t.subject <> 'פנייה (פרטי הלקוח נמחקו)' or t.description is not null);
  get diagnostics v_more = row_count;
  perform set_config('app.ticket_server', '', true);
  v_count := v_count + v_more;
  -- owner answers (021751): the notes of the replies logged on those tickets
  update public.ticket_replies r set body = null
   where r.organization_id = p_org and r.ticket_id = any (v_ids) and r.body is not null;
  get diagnostics v_more = row_count;
  v_count := v_count + v_more;
  -- TKT-05 (021951): the comments the customer wrote on those tickets' satisfaction surveys (the score stays)
  update public.ticket_survey_comments c set comment = null, erased_at = now()
   where c.organization_id = p_org and c.comment is not null
     and c.response_id in (select r.id from public.ticket_survey_responses r
                            where r.organization_id = p_org and r.ticket_id = any (v_ids));
  get diagnostics v_more = row_count;
  v_count := v_count + v_more;
  -- after the update above, so its own entry is erased too
  update public.audit_log a set changes = '{"erased": true}'::jsonb
   where a.organization_id = p_org and a.entity_type = 'tickets' and a.entity_id = any (v_ids)
     and a.changes is distinct from '{"erased": true}'::jsonb;
  get diagnostics v_more = row_count;
  v_count := v_count + v_more;
  update public.notifications n set body = null
   where n.organization_id = p_org and n.entity_type = 'ticket' and n.entity_id = any (v_ids) and n.body is not null;
  get diagnostics v_more = row_count;
  return v_count + v_more;
end;
$$;

revoke all on function app.tickets_erase(uuid, text, uuid) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
