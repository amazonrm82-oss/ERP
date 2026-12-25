-- =============================================================================
-- CAP-07 double opt-in (owner's answer (3) א of 26 October 2026, DECISIONS.md CAP-07): a public-form tick on a locked address
-- gives the consent back only after the person confirms it from the address itself
-- =============================================================================
-- Since 020975 a tick on the public form for an address that is locked (an opt-out, an erasure block, the business's blocklist)
-- is kept as public.consents.state = 'awaiting_confirmation' (source 'form') and lifts nothing. Now that email and SMS providers
-- exist, such an entry sends ONE confirmation message to the address, and the person confirms it on the existing CNS-10
-- preferences page. No new service-key function, no new public page, no new job kind:
--
-- * The message is an OPS-04 `message.send` job of a NEW SERVICE type 'consent_confirm' (owner's answer (888) ב: the person
--   asked for the messages by ticking the box; the message only asks to confirm and offers nothing; app.message_types and
--   app.service_message_types gain it, so app.jobs_service_due_idx is rebuilt here), from a DRAFT template of that type,
--   marked with the server-only notice_kind 'consent_confirmation' (wording 'confirm-draft-1', = DEFAULT_CONSENT_CONFIRMATION_
--   TEMPLATES). Only the mechanism sends it: constraint message_templates_consent_confirm_mark ties the type to the mark, and a
--   person never writes the mark, so a business can neither create a template of the type nor convert one to it; every
--   person's and rule's send path already refuses a marked template (record_message:notice_template). Seeded
--   once per business and channel when first needed (app.consent_confirmation_template_seeds; a deleted one is not brought back;
--   never past the 50 cap). A service type because the address is opted out of marketing by definition: the queue's check
--   (job_message_may_send, unchanged) then refuses it only when app.consent_service_blocked holds. The payload is ids only:
--   {channel, message_type, template_id, lead_id | contact_id, consent_confirmation_id, event_at} (condition (55); app.job_payload_ok
--   is 021637's body plus the key). The channel: email for an email consent, SMS for an SMS or WhatsApp consent (proof that the
--   person holds the phone; WhatsApp Cloud sends only approved templates), only while app.sms_channel_open; never another
--   channel. The merge field {קישור לאישור} joins app.message_merge_fields() and is a field of the type only
--   (app.message_type_fields: first name, business name and phone, the link). English counterparts are rows 27 and 28 of app.english_notice_texts (HEB-07 strict rule).
-- * Where it starts: an AFTER INSERT trigger on public.consents (consents_confirmation_queue) for an ORIGINAL awaiting entry
--   (copied_from null: a conversion's or merge's copy never sends), in its own exception block (40P01, 40001, 55P03 raised
--   again), so intake_submit never fails because of it. One decision per awaiting entry in app.consent_confirmations (ids,
--   hashes and codes only; RLS on, no grants; cascades with the entry). Nothing is queued (outcome recorded) without the key, in
--   a business that cannot write or whose public pages are closed, for a record gone or whose current address is not the one
--   ticked, when the lock is not one a confirmation may lift (below), without SMS room for a phone, for an address the service
--   rule blocks, over a cap, without a template of the customer's language, or for a template that cannot be sent.
-- * Caps (app.consent_confirmation_limits, a transaction may only lower them), judged under one advisory lock per business: one
--   confirmation per address (its hash, so an SMS and a WhatsApp tick of one phone share it) per business day, three per address
--   in 30 days, 200 per business a business day. The awaiting entry itself is already one per record, channel and day (020975).
-- * An entry that ended 'no_key' is decided again by the last step of the consent backfill (app.consent_backfill_hashes:
--   020970's body plus app.consent_confirmation_requeue_no_key, after the blocklist and erasure steps, so a pending entry
--   written meanwhile is judged hashed), under the same rule, the 30 days and the caps; each business in its own exception
--   block (a failure is a warning, never the backfill's), businesses in id order and a busy one (try-lock) left to the next run.
--   An entry that becomes 'no_template' then tells the owners as on insert.
-- * Expiry: an awaiting entry is confirmed only within app.consent_confirmation_days() (30) of the tick; the job carries
--   event_at = tick + 30 days, so the queue cancels a message still waiting then.
-- * THE LIFT RULE (app.consent_confirmation_ok; the composers, the page and the write all ask it):
--   - lifted (owner's answer (889) ב): ONLY the person's own opt-outs: register entries the walk counts as the person's own
--     (app.consent_register_walk's o_own: source 'preferences' or 'preferences_staff_link', or source 'unsubscribe' with method
--     'קישור הסרה', the unsubscribe link and the preferences page), and the person's own unsubscribe-link entries of that
--     channel on the blocklist (marked removed 'resubscribed', as the CNS-10 re-subscribe does). The person proves it is theirs
--     by opening a link that only the address received. An opt-out staff typed (manual), an import's denial, an SMS or
--     WhatsApp "הסר" reply and an erasure at the person's request ((886) א, (887) א) are never lifted: 'not_liftable'.
--   - never lifted either: any other blocklist entry (an owner's, on 'all', an SMS or WhatsApp "הסר" reply, an entry still waiting for
--     its hash): CNS-06, the blocklist is never opened by a consent, and (231) ב left SMS-reply entries out of the page's
--     re-subscribe too. An erasure block ('blocked' in the register's walk): not in this build, because the queue's service rule
--     (app.consent_service_blocked, part of the pinned send path) already refuses every message to an erased address, so no
--     confirmation could reach it; a question to the owner (CNS rule: an erasure is lifted only by a form consent).
--   - refused also when: the awaiting entry is older than 30 days, already confirmed, its record or address changed, an opt-out
--     of the address was written after the tick (the person's later word wins), or an opt-out of the channel waits for its hash.
-- * The confirmation itself: the composer (app.email_compose_core / app.sms_compose_core: the latest bodies plus one branch and
--   one link block) mints, last, a CNS-10 token through app.consent_preference_mint for the awaiting entry's record and CONSENT
--   channel (a WhatsApp consent's token is a WhatsApp token sent by SMS) and marks it with the server-only
--   app.consent_preference_tokens.confirm_consent_id. That token is the link's active token, so /f/prefs/<token> opens the full
--   page: public.consent_preferences_public answers can_turn_on (app.consent_preference_channels: 021222's body plus one block)
--   and `confirm` (the page then says it is a confirmation); public.consent_preferences_submit (021604's body plus one branch)
--   writes, under the blocklist's business lock and judged again, the 'granted' COPY of the awaiting entry that 020975's header
--   prescribes: source 'form', copied_from = the awaiting entry (its address hash, its wording and wording version, its time:
--   app.consent_prepare keeps a copy's time and takes no write-time lock for it), method 'אישור כפול: <the form's method>'; the
--   register's walk reads a form grant as ending a run of opt-outs. A newer token of the link (a staff link, a marketing
--   message's) replaces it as for any link; the older confirmation token then only unsubscribes.
-- * message_templates_notice_kind_check gets the new mark, message_templates_message_type_check the new type, and
--   message_templates_consent_confirm_mark ties them; all three added NOT VALID here and validated in the next migration file.
-- No row is deleted; no statement starts with drop; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The template mark (validated in the next migration file)
-- ----------------------------------------------------------------------------
alter table public.message_templates
  drop constraint if exists message_templates_notice_kind_check,
  add constraint message_templates_notice_kind_check
    check (notice_kind is null or notice_kind in ('punch_card_low', 'punch_card_expiry',
                                                  'meeting_confirm', 'meeting_moved', 'meeting_day', 'meeting_hour',
                                                  'signature_reminder', 'instant_reply_open', 'instant_reply_closed',
                                                  'collection_reminder', 'review_request', 'quote_reminder',
                                                  'document_link', 'recurring_card_update', 'consent_confirmation')) not valid;
alter table public.message_templates
  drop constraint if exists message_templates_message_type_check,
  add constraint message_templates_message_type_check
    check (message_type in ('meeting_reminder', 'requested_document', 'collection', 'verification_code', 'punch_card_notice', 'instant_reply', 'consent_confirm', 'review_request', 'marketing')) not valid;
-- owner (888) ב: a confirmation template is the system's own, and the mark belongs to that type only (a person never writes
-- notice_kind, so a business can neither create a template of the type nor convert one to it or away from it)
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'message_templates_consent_confirm_mark'
                    and conrelid = 'public.message_templates'::regclass) then
    alter table public.message_templates add constraint message_templates_consent_confirm_mark
      check ((message_type = 'consent_confirm') = (notice_kind is not distinct from 'consent_confirmation')) not valid;
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The type (owner (888) ב): 021235's lists plus consent_confirm, a service type, and its closed field list
-- ----------------------------------------------------------------------------
create or replace function app.message_types() returns text[]
language sql immutable
set search_path = ''
as $$ select array['meeting_reminder', 'requested_document', 'collection', 'verification_code', 'punch_card_notice', 'instant_reply', 'consent_confirm', 'review_request', 'marketing']::text[] $$;
revoke all on function app.message_types() from public, anon, authenticated;

create or replace function app.service_message_types() returns text[]
language sql immutable
set search_path = ''
as $$ select array['meeting_reminder', 'requested_document', 'collection', 'verification_code', 'punch_card_notice', 'instant_reply', 'consent_confirm']::text[] $$;
revoke all on function app.service_message_types() from public, anon, authenticated;
-- RVW-76: the partial index folds the service list into its predicate when it is built
reindex index app.jobs_service_due_idx;


-- 021531's list, plus {קישור לאישור}, mirrored by MESSAGE_MERGE_FIELDS
create or replace function app.message_merge_fields() returns text[]
language sql immutable
set search_path = ''
as $$
  select array['שם פרטי', 'שם מלא', 'שם הנציג', 'שם העסק', 'תאריך', 'שעה', 'מסמך', 'סכום', 'מועד תשלום', 'קישור להצעה',
               'טלפון העסק', 'כתובת העסק', 'תוקף', 'תוכן העדכון', 'קישור הסרה', 'קוד אימות', 'שם הכרטיסייה', 'כניסות',
               'מיקום', 'קישור', 'שם המסמך', 'קישור לביקורת', 'קישור למסמך', 'קישור לעדכון כרטיס', 'קישור לאישור']::text[]
$$;
revoke all on function app.message_merge_fields() from public, anon;

-- 021235's lists plus the confirmation's (mirrored by SERVICE_TYPE_FIELDS)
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
  end
$function$;
revoke all on function app.message_type_fields(text) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The token of a confirmation (server only; null on every other token)
-- ----------------------------------------------------------------------------
alter table app.consent_preference_tokens add column if not exists confirm_consent_id uuid;
comment on column app.consent_preference_tokens.confirm_consent_id is
  'CAP-07 double opt-in: the awaiting_confirmation consent this token was sent to confirm (set only by app.consent_confirmation_link_issue).';

-- ----------------------------------------------------------------------------
-- Tables (schema app, RLS on, no grants)
-- ----------------------------------------------------------------------------
-- one decision per original awaiting entry: what was decided, the job when one was queued, and when it was confirmed
create table if not exists app.consent_confirmations (
  id               uuid not null default gen_random_uuid() primary key,
  organization_id  uuid not null,
  consent_id       uuid not null,
  lead_id          uuid,
  contact_id       uuid,
  channel          text not null check (channel in ('email', 'sms', 'whatsapp')),
  job_channel      text check (job_channel in ('email', 'sms')),
  address_hash     text,
  business_day     date not null,
  job_id           uuid,
  outcome          text not null check (outcome in ('queued', 'confirmed', 'no_key', 'not_writable', 'pages_closed', 'record_gone',
                                                     'address_changed', 'not_liftable', 'no_sms', 'blocked', 'capped',
                                                     'no_template', 'template', 'failed')),
  link_at          timestamptz,
  confirmed_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, consent_id),
  constraint consent_confirmations_consent_fk foreign key (organization_id, consent_id)
    references public.consents (organization_id, id) on delete cascade,
  constraint consent_confirmations_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete set null (lead_id),
  constraint consent_confirmations_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete set null (contact_id)
);
create index if not exists consent_confirmations_lead_idx on app.consent_confirmations (organization_id, lead_id);
create index if not exists consent_confirmations_contact_idx on app.consent_confirmations (organization_id, contact_id);
create index if not exists consent_confirmations_job_idx on app.consent_confirmations (job_id) where job_id is not null;
create index if not exists consent_confirmations_sent_idx on app.consent_confirmations (organization_id, address_hash, created_at)
  where job_id is not null;
create index if not exists consent_confirmations_day_idx on app.consent_confirmations (organization_id, business_day)
  where job_id is not null;
alter table app.consent_confirmations enable row level security;
revoke all on app.consent_confirmations from public, anon, authenticated, service_role;

-- a template seeded once per business and channel (a deleted one is not brought back)
create table if not exists app.consent_confirmation_template_seeds (
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  channel          text not null check (channel in ('email', 'sms')),
  seeded_at        timestamptz not null default now(),
  primary key (organization_id, channel)
);
alter table app.consent_confirmation_template_seeds enable row level security;
revoke all on app.consent_confirmation_template_seeds from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Limits (a transaction may only lower them)
-- ----------------------------------------------------------------------------
create or replace function app.consent_confirmation_days() returns integer
language sql immutable
set search_path = ''
as $$ select 30 $$;
revoke all on function app.consent_confirmation_days() from public, anon, authenticated, service_role;

create or replace function app.consent_confirmation_limits(out o_address_day integer, out o_address_window integer,
                                                           out o_business_day integer)
language plpgsql stable
set search_path = ''
as $$
declare
  v_set text;
begin
  o_address_day := 1;
  o_address_window := 3;
  o_business_day := 200;
  v_set := current_setting('app.consent_confirmation_address_day', true);
  if v_set ~ '^[0-9]{1,6}$' then o_address_day := least(o_address_day, v_set::integer); end if;
  v_set := current_setting('app.consent_confirmation_address_window', true);
  if v_set ~ '^[0-9]{1,6}$' then o_address_window := least(o_address_window, v_set::integer); end if;
  v_set := current_setting('app.consent_confirmation_business_day', true);
  if v_set ~ '^[0-9]{1,6}$' then o_business_day := least(o_business_day, v_set::integer); end if;
end;
$$;
revoke all on function app.consent_confirmation_limits() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The DRAFT templates (= DEFAULT_CONSENT_CONFIRMATION_TEMPLATES)
-- ----------------------------------------------------------------------------
create or replace function app.seed_consent_confirmation_templates(p_org uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_channel text;
  v_name text;
  -- review: the SMS holds no first name and few fixed words, so a business name at its 120-character cap plus the link
  -- (the site address and a 64-character token) stays under the 300-character service cap (the composer still refuses
  -- too_long); an SMS or WhatsApp consent is never confirmed by email, which would not prove the phone
  v_sms_body constant text := '{שם העסק}: ביקשתם לקבל מאיתנו עדכונים. לאישור: {קישור לאישור}';
  v_email_body constant text := 'שלום {שם פרטי},' || chr(10) || chr(10)
    || 'סימנתם בטופס של {שם העסק} שתרצו לקבל מאיתנו עדכונים ופרסומות. כדי לאשר, פתחו את הקישור וסמנו את האישור: {קישור לאישור}' || chr(10) || chr(10)
    || 'אם לא ביקשתם, אפשר להתעלם מההודעה: לא נשלח אליכם הודעות שיווקיות.' || chr(10) || chr(10) || '{שם העסק}';
begin
  if p_org is null then
    return;
  end if;
  foreach v_channel in array array['sms', 'email'] loop
    continue when exists (select 1 from app.consent_confirmation_template_seeds s
                           where s.organization_id = p_org and s.channel = v_channel);
    -- a marked template the business already holds counts as seeded
    if exists (select 1 from public.message_templates t
                where t.organization_id = p_org and t.notice_kind = 'consent_confirmation' and t.channel = v_channel) then
      insert into app.consent_confirmation_template_seeds (organization_id, channel) values (p_org, v_channel)
      on conflict do nothing;
      continue;
    end if;
    v_name := case v_channel when 'email' then 'אישור הרשמה לדיוור (אימייל)' else 'אישור הרשמה לדיוור (SMS)' end;
    -- the cap's own lock (app.message_templates_cap), the count judged under it
    perform pg_advisory_xact_lock(hashtextextended('message_templates:' || p_org::text, 0));
    continue when (select count(*) from public.message_templates t where t.organization_id = p_org) >= 50;
    -- a template of the business already holds the name: skipped until the next try
    continue when exists (select 1 from public.message_templates t where t.organization_id = p_org and lower(t.name) = lower(v_name));
    begin
      insert into public.message_templates (organization_id, name, channel, message_type, subject, body, notice_kind, wording_version)
      values (p_org, v_name, v_channel, 'consent_confirm',
              case when v_channel = 'email' then 'אישור קבלת עדכונים מ-{שם העסק}' end,
              case when v_channel = 'email' then v_email_body else v_sms_body end, 'consent_confirmation', 'confirm-draft-1');
      insert into app.consent_confirmation_template_seeds (organization_id, channel) values (p_org, v_channel)
      on conflict do nothing;
    exception when others then
      raise warning 'consent confirmation template not seeded for business % (SQLSTATE %)', p_org, sqlstate;
    end;
  end loop;
end;
$$;
revoke all on function app.seed_consent_confirmation_templates(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- THE LIFT RULE: whether this awaiting entry may be confirmed now (see the header). p_hash is the address the caller judges
-- (the token's, or the awaiting entry's own); null answers false.
-- ----------------------------------------------------------------------------
create or replace function app.consent_confirmation_ok(p_org uuid, p_consent uuid, p_lead uuid, p_contact uuid, p_hash text)
returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_c public.consents;
  v_kind text;
  v_current text;
  v_state text;
  v_own boolean;
begin
  if p_org is null or p_consent is null or p_hash is null or num_nonnulls(p_lead, p_contact) <> 1
     or not app.consent_key_present() then
    return false;
  end if;
  select * into v_c from public.consents c where c.organization_id = p_org and c.id = p_consent;
  if v_c.id is null or v_c.state <> 'awaiting_confirmation' or v_c.source <> 'form' or v_c.copied_from is not null
     or v_c.hash_version <> 1 or v_c.address_hash is distinct from p_hash
     or v_c.lead_id is distinct from p_lead or v_c.contact_id is distinct from p_contact
     or v_c.created_at <= now() - make_interval(days => app.consent_confirmation_days()) then
    return false;
  end if;
  -- confirmed already (the page answers 'in' then anyway)
  if exists (select 1 from public.consents g where g.organization_id = p_org and g.copied_from = v_c.id and g.state = 'granted') then
    return false;
  end if;
  -- the record still lives and still holds the address ticked
  if not app.consent_preference_record_live(p_org, p_lead, p_contact) then
    return false;
  end if;
  v_kind := app.consent_address_kind(v_c.channel);
  v_current := app.consent_record_address(p_org, p_lead, p_contact, v_c.channel);
  if v_current is null or app.consent_address_hash(p_org, v_kind, v_current, 1::smallint) is distinct from p_hash then
    return false;
  end if;
  -- the person's later word wins: an opt-out of the address after the tick (any record of the business)
  if exists (select 1 from public.consents o
              where o.organization_id = p_org and o.channel = v_c.channel and o.address_hash = p_hash and o.hash_version = 1
                and o.state in ('withdrawn', 'denied') and o.created_at > v_c.created_at
                and not exists (select 1 from public.consents ox where ox.organization_id = o.organization_id and ox.cancels = o.id)) then
    return false;
  end if;
  -- an opt-out of the channel still waiting for its hash cannot be compared (fail closed, as relist_ok)
  if exists (select 1 from public.consents o
              where o.organization_id = p_org and o.channel = v_c.channel and o.address_hash is null and o.hash_version = 1
                and o.state in ('withdrawn', 'denied')
                and not exists (select 1 from public.consents ox where ox.organization_id = o.organization_id and ox.cancels = o.id)) then
    return false;
  end if;
  -- the blocklist: only the person's own unsubscribe-link entries of this channel are lifted; anything else (an owner's entry,
  -- one on 'all', an SMS or WhatsApp reply, an entry waiting for its hash) keeps the address closed (CNS-06)
  if exists (select 1 from public.consent_blocklist b
              where b.organization_id = p_org and b.removed_at is null and b.kind = v_kind and b.channel in ('all', v_c.channel)
                and (b.address_hash is null
                     or (b.address_hash = p_hash and (b.reason <> 'unsubscribe_link' or b.channel <> v_c.channel)))) then
    return false;
  end if;
  -- owner (889) ב: only the person's own opt-outs are lifted. The register's one walk (app.consent_register_walk, the rule
  -- of app.consent_preference_relist_ok): 'out' only through the person's own unsubscribes (the link or the preferences
  -- page) may be lifted; an opt-out staff typed, an import's denial, a "הסר" reply or an erasure ('blocked') never
  select w.o_state, w.o_own into v_state, v_own from app.consent_register_walk(p_org, v_c.channel, p_hash, null, null) w;
  if v_state = 'blocked' or (v_state = 'out' and not coalesce(v_own, false)) then
    return false;
  end if;
  return true;
end;
$$;
revoke all on function app.consent_confirmation_ok(uuid, uuid, uuid, uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Whether a waiting confirmation may still go (the composers ask it right before sending); null = it may
-- ----------------------------------------------------------------------------
create or replace function app.consent_confirmation_refusal(p_org uuid, p_job app.jobs, p_lead uuid, p_contact uuid,
                                                            p_template public.message_templates)
returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_row app.consent_confirmations;
begin
  select * into v_row from app.consent_confirmations r
   where r.organization_id = p_org and r.job_id = p_job.id
     and r.id::text = (p_job.payload ->> 'consent_confirmation_id');
  if v_row.id is null or v_row.outcome <> 'queued' or v_row.job_channel is distinct from (p_job.payload ->> 'channel') then
    return 'confirmation_changed';
  end if;
  if v_row.lead_id is distinct from p_lead or v_row.contact_id is distinct from p_contact then
    return 'customer_changed';
  end if;
  if p_template.notice_kind is distinct from 'consent_confirmation' or p_template.message_type is distinct from 'consent_confirm'
     or strpos(coalesce(p_template.body, '') || coalesce(p_template.subject, ''), '{קישור לאישור}') = 0 then
    return 'template_changed';
  end if;
  if not coalesce(app.org_public_pages_open(p_org), false) then
    return 'confirmation_pages_closed';
  end if;
  if not coalesce(app.consent_confirmation_ok(p_org, v_row.consent_id, v_row.lead_id, v_row.contact_id, v_row.address_hash), false) then
    return 'confirmation_closed';
  end if;
  return null;
end;
$$;
revoke all on function app.consent_confirmation_refusal(uuid, app.jobs, uuid, uuid, public.message_templates) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The confirmation link of a job: a CNS-10 token of the awaiting entry's record and consent channel, marked as this entry's
-- confirmation; null when it cannot be made (the composer answers 'link'). Called only by the composers, on the job's lease.
-- ----------------------------------------------------------------------------
create or replace function app.consent_confirmation_link_issue(p_org uuid, p_job uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row app.consent_confirmations;
  v_token text;
  v_hash text;
  v_current text;
begin
  select * into v_row from app.consent_confirmations r where r.organization_id = p_org and r.job_id = p_job;
  if v_row.id is null or v_row.outcome <> 'queued' then
    return null;
  end if;
  -- review: the record's current address must still be the one ticked BEFORE anything is minted, so a failed comparison
  -- never replaces the link's active token
  v_current := app.consent_record_address(p_org, v_row.lead_id, v_row.contact_id, v_row.channel);
  if v_current is null or v_row.address_hash is null
     or app.consent_address_hash(p_org, app.consent_address_kind(v_row.channel), v_current, 1::smallint) is distinct from v_row.address_hash then
    return null;
  end if;
  begin
    v_token := app.consent_preference_mint(p_org, v_row.lead_id, v_row.contact_id, v_row.channel, null);
  exception when sqlstate 'P0001' or sqlstate '22023' then
    return null;
  end;
  update app.consent_preference_tokens t
     set confirm_consent_id = v_row.consent_id
   where t.token_hash = encode(sha256(convert_to(v_token, 'UTF8')), 'hex') and t.organization_id = p_org
  returning t.address_hash into v_hash;
  if v_hash is distinct from v_row.address_hash then
    return null;
  end if;
  update app.consent_confirmations r set link_at = now(), updated_at = now() where r.id = v_row.id;
  return v_token;
end;
$$;
revoke all on function app.consent_confirmation_link_issue(uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The confirmation written from the page (public.consent_preferences_submit's branch): under the blocklist's business lock,
-- judged again; marks the person's own unsubscribe-link entries removed, writes the 'granted' copy of the awaiting entry.
-- Answers 'saved' or 'refused'.
-- ----------------------------------------------------------------------------
create or replace function app.consent_confirmation_confirm(p_org uuid, p_consent uuid, p_lead uuid, p_contact uuid, p_hash text)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_c public.consents;
  v_removed integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('consent_blocklist:' || p_org::text, 0));
  if not coalesce(app.consent_confirmation_ok(p_org, p_consent, p_lead, p_contact, p_hash), false) then
    return 'refused';
  end if;
  select * into v_c from public.consents c where c.organization_id = p_org and c.id = p_consent;
  with removed as (
    update public.consent_blocklist b
       set removed_at = now(), removed_reason = 'resubscribed', removed_by = null
     where b.organization_id = p_org and b.removed_at is null and b.reason = 'unsubscribe_link'
       and b.channel = v_c.channel and b.kind = app.consent_address_kind(v_c.channel) and b.address_hash = p_hash
    returning b.id)
  select count(*) into v_removed from removed;
  if v_removed > 0 then
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (p_org, null, 'consent_blocklist_remove', 'consent_blocklist', null,
            jsonb_build_object('channel', v_c.channel, 'reason', 'resubscribed', 'removed', v_removed, 'confirmation', true));
  end if;
  begin
    insert into public.consents (organization_id, lead_id, contact_id, channel, state, source, method, wording, wording_version,
                                 copied_from)
    values (p_org, v_c.lead_id, v_c.contact_id, v_c.channel, 'granted', 'form',
            left('אישור כפול: ' || coalesce(v_c.method, 'טופס'), 200), v_c.wording, v_c.wording_version, v_c.id);
  exception when sqlstate 'P0001' then
    raise exception 'the confirmation was refused' using errcode = 'P0001', hint = 'consent:address_blocked';
  end;
  update app.consent_confirmations r
     set outcome = 'confirmed', confirmed_at = now(), updated_at = now()
   where r.organization_id = p_org and r.consent_id = p_consent;
  return 'saved';
end;
$$;
revoke all on function app.consent_confirmation_confirm(uuid, uuid, uuid, uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- An original awaiting entry was written: one confirmation message to the address, or the reason none. Answers the outcome
-- (null = nothing decided: not an original awaiting entry, or decided before).
-- ----------------------------------------------------------------------------
create or replace function app.consent_confirmation_queue(p_consent uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_c public.consents;
  v_org uuid;
  v_id uuid := gen_random_uuid();
  v_zone text;
  v_day date;
  v_job_channel text;
  v_address text;
  v_locale text;
  v_template uuid;
  v_problem text;
  v_outcome text;
  v_job uuid;
  v_limits record;
  v_service boolean;
  v_prior app.consent_confirmations;
begin
  select * into v_c from public.consents c where c.id = p_consent;
  if v_c.id is null or v_c.state <> 'awaiting_confirmation' or v_c.source <> 'form' or v_c.copied_from is not null then
    return null;
  end if;
  v_org := v_c.organization_id;
  -- decided once; review: an entry that ended 'no_key' (written while consent_hash_key was missing) is decided again by the
  -- backfill's last step (app.consent_confirmation_requeue_no_key), under the same rule, 30 days and caps, keeping its id
  select * into v_prior from app.consent_confirmations r where r.organization_id = v_org and r.consent_id = v_c.id for update;
  if v_prior.id is not null and v_prior.outcome <> 'no_key' then
    return null;
  elsif v_prior.id is not null then
    v_id := v_prior.id;
  end if;
  v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = v_org));
  v_day := (now() at time zone v_zone)::date;
  v_job_channel := case when v_c.channel = 'email' then 'email' else 'sms' end;

  begin
    v_address := app.consent_record_address(v_org, v_c.lead_id, v_c.contact_id, v_c.channel);
    v_outcome := case
      when v_c.address_hash is null or v_c.hash_version <> 1 or not app.consent_key_present() then 'no_key'
      when not coalesce(app.org_writable(v_org), false) then 'not_writable'
      when not coalesce(app.org_public_pages_open(v_org), false) then 'pages_closed'
      when num_nonnulls(v_c.lead_id, v_c.contact_id) <> 1
           or not app.consent_preference_record_live(v_org, v_c.lead_id, v_c.contact_id) then 'record_gone'
      when v_address is null
           or app.consent_address_hash(v_org, app.consent_address_kind(v_c.channel), v_address, 1::smallint)
              is distinct from v_c.address_hash then 'address_changed'
      when not coalesce(app.consent_confirmation_ok(v_org, v_c.id, v_c.lead_id, v_c.contact_id, v_c.address_hash), false) then 'not_liftable'
      when v_job_channel = 'sms' and not coalesce(app.sms_channel_open(v_org), false) then 'no_sms'
    end;
    if v_outcome is null then
      -- the queue's own service rule, judged now on the address the job will reach (cannot check = blocked)
      v_service := app.consent_service_blocked(v_org, v_job_channel, v_address);
      if coalesce(v_service, true) then
        v_outcome := 'blocked';
      end if;
    end if;
    if v_outcome is null then
      -- the caps, under one lock per business (counted only on rows that queued a job)
      perform pg_advisory_xact_lock(hashtextextended('consent_confirmation:' || v_org::text, 0));
      select * into v_limits from app.consent_confirmation_limits();
      if (select count(*) from app.consent_confirmations r
           where r.organization_id = v_org and r.business_day = v_day and r.job_id is not null) >= v_limits.o_business_day
         or (select count(*) from app.consent_confirmations r
              where r.organization_id = v_org and r.address_hash = v_c.address_hash and r.job_id is not null
                and r.business_day = v_day) >= v_limits.o_address_day
         or (select count(*) from app.consent_confirmations r
              where r.organization_id = v_org and r.address_hash = v_c.address_hash and r.job_id is not null
                and r.created_at > now() - make_interval(days => app.consent_confirmation_days())) >= v_limits.o_address_window then
        v_outcome := 'capped';
      end if;
    end if;
    if v_outcome is null then
      perform app.seed_consent_confirmation_templates(v_org);
      v_locale := app.customer_locale(v_org, v_c.contact_id, v_c.lead_id);
      -- HEB-07 (685) ב: an English customer only from an English template, everyone else never from one
      select t.id into v_template
        from public.message_templates t
       where t.organization_id = v_org and t.channel = v_job_channel and t.is_active
         and t.message_type = 'consent_confirm' and t.notice_kind = 'consent_confirmation'
         and app.template_locale_ok(t.locale, v_locale)
       order by t.created_at, t.id
       limit 1;
      if v_template is null then
        v_outcome := 'no_template';
      else
        v_problem := app.message_template_sendable(v_org, v_template);
        if v_problem is not null then
          perform app.message_send_refused(v_org, v_template, v_problem);
          v_outcome := 'template';
        end if;
      end if;
    end if;
    if v_outcome is null then
      v_job := app.enqueue_job(
        v_org, 'message.send',
        jsonb_build_object('channel', v_job_channel, 'message_type', 'consent_confirm', 'template_id', v_template,
                           'consent_confirmation_id', v_id,
                           'event_at', to_char((v_c.created_at + make_interval(days => app.consent_confirmation_days())) at time zone 'UTC',
                                               'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
          || case when v_c.lead_id is not null then jsonb_build_object('lead_id', v_c.lead_id)
                  else jsonb_build_object('contact_id', v_c.contact_id) end);
      v_outcome := 'queued';
    end if;
  exception
    when deadlock_detected or serialization_failure or lock_not_available then
      raise;
    when others then
      raise warning 'consent confirmation of consent % failed (SQLSTATE %)', v_c.id, sqlstate;
      v_outcome := 'failed';
      v_job := null;
  end;
  insert into app.consent_confirmations (id, organization_id, consent_id, lead_id, contact_id, channel, job_channel, address_hash,
                                         business_day, job_id, outcome)
  values (v_id, v_org, v_c.id, v_c.lead_id, v_c.contact_id, v_c.channel, case when v_job is not null then v_job_channel end,
          v_c.address_hash, v_day, v_job, v_outcome)
  on conflict (organization_id, consent_id) do update
     set lead_id = excluded.lead_id, contact_id = excluded.contact_id, job_channel = excluded.job_channel,
         address_hash = excluded.address_hash, business_day = excluded.business_day, job_id = excluded.job_id,
         outcome = excluded.outcome, updated_at = now()
   where app.consent_confirmations.outcome = 'no_key';
  return v_outcome;
end;
$$;
revoke all on function app.consent_confirmation_queue(uuid) from public, anon, authenticated, service_role;

-- the trigger: an original awaiting entry was written (intake_submit's app.intake_marketing_consent); never fails the write
create or replace function app.consents_confirmation_queue() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.consent_confirmation_queue(new.id);
  return null;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'consents_confirmation_queue: % (consent %)', sqlstate, new.id;
    return null;
end;
$$;
revoke all on function app.consents_confirmation_queue() from public, anon, authenticated, service_role;

create or replace trigger consents_confirmation_queue after insert on public.consents
  for each row when (new.state = 'awaiting_confirmation' and new.copied_from is null)
  execute function app.consents_confirmation_queue();

-- HEB-07 (678) ב: no English template for an English customer: the owners are told once a day (021467's rule)
create or replace function app.consent_confirmations_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- a 'no_key' entry decided again by the backfill (an update) tells the owners as a new one does
  if tg_op = 'UPDATE' and old.outcome = 'no_template' then
    return null;
  end if;
  perform app.english_template_tell(new.organization_id, array['consent_confirmation'], 'consent_confirmation',
                                    array[case when new.channel = 'email' then 'email' else 'sms' end],
                                    app.sms_channel_open(new.organization_id), new.contact_id, new.lead_id, null, false);
  return null;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'consent_confirmations_english: % (consent %)', sqlstate, new.consent_id;
    return null;
end;
$$;
revoke all on function app.consent_confirmations_english() from public, anon, authenticated, service_role;
create or replace trigger consent_confirmations_english after insert or update of outcome on app.consent_confirmations
  for each row when (new.outcome = 'no_template') execute function app.consent_confirmations_english();

-- ----------------------------------------------------------------------------
-- Review: the backfill's last step decides again every entry that ended 'no_key' and holds its hash now. Never fails the
-- backfill: each business in its own exception block (any error a warning), businesses in id order, each taken by a try-lock
-- (a business another run holds waits for the next run), at most p_limit entries a run.
-- ----------------------------------------------------------------------------
create or replace function app.consent_confirmation_requeue_no_key(p_limit integer default 2000) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_consent uuid;
  v_count integer := 0;
  v_left integer := greatest(coalesce(p_limit, 2000), 0);
begin
  if not app.consent_key_present() then
    return 0;
  end if;
  for v_org in
    select distinct r.organization_id from app.consent_confirmations r
      join public.consents c on c.organization_id = r.organization_id and c.id = r.consent_id
     where r.outcome = 'no_key' and c.address_hash is not null
     order by r.organization_id
  loop
    exit when v_left <= 0;
    begin
      if pg_try_advisory_xact_lock(hashtextextended('consent_confirmation_requeue:' || v_org::text, 0)) then
        for v_consent in
          select r.consent_id from app.consent_confirmations r
            join public.consents c on c.organization_id = r.organization_id and c.id = r.consent_id
           where r.organization_id = v_org and r.outcome = 'no_key' and c.address_hash is not null
           order by r.created_at, r.id
           limit v_left
        loop
          perform app.consent_confirmation_queue(v_consent);
          v_count := v_count + 1;
          v_left := v_left - 1;
        end loop;
      end if;
    exception when others then
      raise warning 'consent confirmation requeue for business % failed (SQLSTATE %)', v_org, sqlstate;
    end;
  end loop;
  return v_count;
end;
$$;
revoke all on function app.consent_confirmation_requeue_no_key(integer) from public, anon, authenticated, service_role;

-- 020970's body plus the requeue, last (after the erasures and the blocklist entries written while the key was missing);
-- the count it answers is unchanged
CREATE OR REPLACE FUNCTION app.consent_backfill_hashes()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_count integer;
  v_more integer;
begin
  if not app.consent_key_present() then
    return 0;
  end if;
  update public.consents c
     set address_hash = app.consent_address_hash(p.organization_id, p.kind, p.value, 1::smallint)
    from app.consent_pending_address p
   where p.consent_id = c.id and p.value is not null
     and c.address_hash is null and c.hash_version = 1;
  get diagnostics v_count = row_count;
  -- a copy whose source has its hash by now takes it (a copy can be left without a value)
  update public.consents c
     set address_hash = s.address_hash
    from public.consents s
   where s.id = c.copied_from and s.organization_id = c.organization_id
     and c.address_hash is null and c.hash_version = 1
     and s.address_hash is not null and s.hash_version = 1;
  get diagnostics v_more = row_count;
  v_count := v_count + v_more;
  update app.consent_pending_address p
     set value = null
    from public.consents c
   where c.id = p.consent_id and c.address_hash is not null and p.value is not null;
  -- privacy erasures paused while the key was missing (app.complete_pending_erasures)
  perform app.complete_pending_erasures();
  -- CNS-06: blocklist entries written while the key was missing (after the erasures: a bad entry never holds them up)
  v_count := v_count + app.consent_blocklist_backfill();
  -- CAP-07 double opt-in: an awaiting entry that ended 'no_key' is decided again now that its hash is there (never fails)
  begin
    perform app.consent_confirmation_requeue_no_key();
  exception when others then
    raise warning 'consent confirmation requeue failed (SQLSTATE %)', sqlstate;
  end;
  return v_count;
end;
$function$;
revoke all on function app.consent_backfill_hashes() from public, anon, authenticated;
grant execute on function app.consent_backfill_hashes() to service_role;

-- ----------------------------------------------------------------------------
-- The queue payload: 021637's body plus an optional consent_confirmation_id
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
                               'recurring_charge_id', 'consent_confirmation_id'))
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

-- ----------------------------------------------------------------------------
-- The email composer: the latest body plus the confirmation's branch and its link (minted last)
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

-- ----------------------------------------------------------------------------
-- The SMS composer: the latest body plus the confirmation's branch and its link (minted last)
-- ----------------------------------------------------------------------------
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
-- The channels a token reaches: 021222's body plus the confirmation token's turn-on
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.consent_preference_channels(p_token app.consent_preference_tokens)
 RETURNS TABLE(channel text, address_hash text, address text, state text, can_turn_on boolean, full_page boolean, own boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_link app.consent_preference_links;
  v_full boolean;
  v_live boolean;
  v_writable boolean;
  v_key boolean;
  v_ch text;
  v_address text;
  v_hash text;
  v_raw text;
  v_locked boolean;
  v_suppressed boolean;
  v_staff_closed boolean;
  v_staff boolean;
begin
  select * into v_link from app.consent_preference_links l where l.id = p_token.link_id;
  v_live := app.consent_preference_record_live(p_token.organization_id, v_link.lead_id, v_link.contact_id);
  -- the full page: the link's active token, of a record that still lives
  v_full := v_link.token_hash = p_token.token_hash and v_live;
  v_writable := coalesce(app.org_writable(p_token.organization_id), false);
  v_key := app.consent_key_present();
  -- owner (250) ב: a link whose active token a person on the staff copied (consent_preference_link_create sets created_by;
  -- the sender's mint clears it) turns its own channel on, under every rule below, for 7 days from that token's creation;
  -- after that it only unsubscribes, like an older link (app.consent_preference_staff_closed). Owner (254) ב: within the 7
  -- days it may also give a first consent on a channel never consented ('unknown'), on the record's current address only;
  -- the link a message carries (created_by null) only unsubscribes and re-subscribes ('out' under relist_ok), never 'unknown'
  v_staff_closed := v_full and app.consent_preference_staff_closed(p_token);
  v_staff := v_link.created_by is not null;
  foreach v_ch in array array['email', 'sms', 'whatsapp'] loop
    v_address := null;
    v_hash := null;
    if v_live then
      v_address := app.consent_record_address(p_token.organization_id, v_link.lead_id, v_link.contact_id, v_ch);
      if v_address is not null and v_key then
        v_hash := app.consent_address_hash(p_token.organization_id, app.consent_address_kind(v_ch), v_address, 1::smallint);
      end if;
    end if;
    if v_ch = p_token.channel then
      -- the token's own channel: always shown, judged on the address the token was made for
      if v_hash is distinct from p_token.address_hash then
        v_address := null;
      end if;
      v_hash := p_token.address_hash;
    elsif not v_full or v_hash is null then
      continue;
    end if;
    v_raw := app.consent_state_of(p_token.organization_id, v_ch, v_hash, null, null);
    state := case when v_raw in ('out', 'blocked', 'listed') then 'out' when v_raw = 'in' then 'in' else 'unknown' end;
    can_turn_on := false;
    -- review 1: ON only on the token's own channel, while the record's current address is the token's address
    if v_staff_closed then
      can_turn_on := false;
    elsif v_ch = p_token.channel and v_full and v_writable and v_address is not null and state = 'unknown' and v_staff then
      v_locked := app.consent_address_locked(p_token.organization_id, v_link.lead_id, v_link.contact_id, v_ch, v_address);
      v_suppressed := app.consent_suppressed(p_token.organization_id, v_ch, v_address);
      can_turn_on := not coalesce(v_locked, true) and v_suppressed is not distinct from false;
    elsif v_ch = p_token.channel and v_full and v_writable and v_address is not null and state = 'out' then
      -- owner (231) ב, (254) ב: only the person's own unsubscribe of this address is lifted here, by either link (fail closed)
      can_turn_on := coalesce(app.consent_preference_relist_ok(p_token.organization_id, v_ch, v_hash), false);
    end if;
    -- CAP-07 double opt-in: the active token a confirmation message carried turns its own channel on while the awaiting entry
    -- may be confirmed (app.consent_confirmation_ok: the lift rule of the migration double_opt_in)
    if not can_turn_on and not v_staff_closed and p_token.confirm_consent_id is not null and v_ch = p_token.channel
       and v_full and v_writable and v_address is not null and state <> 'in' then
      can_turn_on := coalesce(app.consent_confirmation_ok(p_token.organization_id, p_token.confirm_consent_id,
                                                          v_link.lead_id, v_link.contact_id, v_hash), false);
    end if;
    channel := v_ch;
    address_hash := v_hash;
    address := v_address;
    full_page := v_full;
    own := v_ch = p_token.channel;
    return next;
  end loop;
end;
$function$;
revoke all on function app.consent_preference_channels(app.consent_preference_tokens) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The page's reading: 021547's body plus `confirm`
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.consent_preferences_public(p_token text, p_ip_hash text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_token app.consent_preference_tokens;
  v_org public.organizations;
  v_built_with boolean;
  v_channels jsonb;
  v_full boolean := false;
  v_row record;
  v_link app.consent_preference_links;
  v_confirm boolean := false;
  v_confirm_hash text;
begin
  v_token := app.consent_preference_find(p_token);
  if not app.consent_preference_count(v_token.link_id, p_ip_hash) then
    return jsonb_build_object('rate_limited', true);
  end if;
  v_channels := '[]'::jsonb;
  -- review 1: the token's own channel only; the page never tells which other channels hold an address
  for v_row in select * from app.consent_preference_channels(v_token) c where c.own loop
    v_full := v_row.full_page;
    -- CAP-07 double opt-in: the confirmation token's own channel, judged below once the link is read
    if v_token.confirm_consent_id is not null and v_row.channel = v_token.channel and v_row.can_turn_on and v_row.state <> 'in' then
      v_confirm_hash := v_row.address_hash;
    end if;
    -- the channel and its state only: never the address or its hash
    v_channels := v_channels || jsonb_build_array(jsonb_build_object(
      'channel', v_row.channel, 'state', v_row.state, 'can_turn_on', v_row.can_turn_on));
  end loop;
  select * into v_org from public.organizations o where o.id = v_token.organization_id;
  begin
    v_built_with := coalesce(app.show_built_with(v_token.organization_id), true);
  exception when others then
    v_built_with := true;
  end;
  -- HEB-07: the link's record (by the link's own business) and the language it kept; only the language leaves
  select * into v_link from app.consent_preference_links l
   where l.id = v_token.link_id and l.organization_id = v_token.organization_id;
  -- CAP-07 double opt-in: the page says it is a confirmation only while the awaiting entry itself may be confirmed (an expired
  -- one may still be turned on by CNS-10's own rule, but not as a confirmation)
  v_confirm := v_confirm_hash is not null
               and coalesce(app.consent_confirmation_ok(v_token.organization_id, v_token.confirm_consent_id, v_link.lead_id,
                                                        v_link.contact_id, v_confirm_hash), false);
  -- the business's display name and brand, and the channels: nothing about the person or the record
  return jsonb_build_object(
    'business', v_org.name,
    'brand', jsonb_build_object('logo', v_org.logo_path, 'color', v_org.brand_color),
    'built_with', v_built_with,
    'channel', v_token.channel,
    'full', v_full,
    -- owner (250) ב, (232) א: a staff link past its 7 days only unsubscribes; the page says so (as for an older link)
    'unsubscribe_only', v_full and app.consent_preference_staff_closed(v_token),
    'channels', v_channels,
    'confirm', v_confirm,
    'locale', app.customer_locale_kept(v_token.organization_id, v_link.contact_id, v_link.lead_id, null, v_link.customer_locale));
end;
$function$;
revoke all on function public.consent_preferences_public(text, text) from public, anon, authenticated;
grant execute on function public.consent_preferences_public(text, text) to service_role;

-- ----------------------------------------------------------------------------
-- The page's writing: 021604's body plus the confirmation branch
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.consent_preferences_submit(p_token text, p_mode text, p_choices jsonb DEFAULT NULL::jsonb, p_ip_hash text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET statement_timeout TO '60s'
AS $function$
declare
  v_token app.consent_preference_tokens;
  v_link app.consent_preference_links;
  v_item jsonb;
  v_on boolean;
  v_ch text;
  v_row record;
  v_results jsonb := '[]'::jsonb;
  v_result text;
  v_seen text[] := '{}';
  v_removed integer;
  v_source text;
  v_staff uuid;
begin
  v_token := app.consent_preference_find(p_token);
  if p_mode is null or p_mode not in ('unsubscribe', 'unsubscribe_all', 'preferences') then
    raise exception 'unknown mode' using errcode = '22023';
  end if;
  if p_mode = 'preferences' and (p_choices is null or jsonb_typeof(p_choices) <> 'array'
                                 or jsonb_array_length(p_choices) not between 1 and 3) then
    raise exception 'bad choices' using errcode = '22023';
  end if;
  -- lock order (review 5, the purge's order): the link read without a lock, then the record FOR KEY SHARE, then the
  -- link's counter row (the limit), then the blocklist's business lock (in withdraw), then the consent insert
  select * into v_link from app.consent_preference_links l where l.id = v_token.link_id;
  perform app.consent_preference_lock_record(v_token.organization_id, v_link.lead_id, v_link.contact_id);
  if not app.consent_preference_count(v_token.link_id, p_ip_hash) then
    return jsonb_build_object('rate_limited', true);
  end if;
  -- owner (250) ב: every consent written through the active token of a link a person on the staff copied carries source
  -- 'preferences_staff_link' (who copied it and when is the link's 'consent_link' audit entry); every other token keeps
  -- its sources
  v_source := case when v_link.token_hash = v_token.token_hash and v_link.created_by is not null then 'preferences_staff_link' end;
  -- RVW-100: that person is named on what the link writes (the consent's recorder, the 'resubscribed' mark's remover),
  -- while the user exists; a message link names no one
  v_staff := case when v_source is not null then (select u.id from auth.users u where u.id = v_link.created_by) end;

  if p_mode = 'unsubscribe' then
    -- the token's own channel and address, whatever the record holds now (an opt-out is always recorded)
    perform app.consent_preference_withdraw(v_token.organization_id, v_token.link_id, v_token.channel, v_token.address_hash,
                                            coalesce(v_source, 'unsubscribe'), 'קישור הסרה');
    return jsonb_build_object('status', 'done');
  end if;

  if p_mode = 'unsubscribe_all' then
    -- the token's own channel on the token's address; for the active token of a live record also every other channel on the
    -- record's current address (app.consent_preference_channels gives the other rows only then). Removal is the safe side.
    for v_row in select * from app.consent_preference_channels(v_token) loop
      perform app.consent_preference_withdraw(v_token.organization_id, v_token.link_id, v_row.channel, v_row.address_hash,
                                              coalesce(v_source, 'preferences'), 'דף העדפות: הסרה מכל הערוצים');
    end loop;
    return jsonb_build_object('status', 'done');
  end if;

  for v_item in select * from jsonb_array_elements(p_choices) loop
    if jsonb_typeof(v_item) <> 'object' or jsonb_typeof(v_item -> 'on') <> 'boolean'
       or jsonb_typeof(v_item -> 'channel') <> 'string' then
      raise exception 'bad choices' using errcode = '22023';
    end if;
    v_ch := v_item ->> 'channel';
    v_on := (v_item ->> 'on')::boolean;
    if v_ch = any (v_seen) then
      raise exception 'bad choices' using errcode = '22023';
    end if;
    v_seen := v_seen || v_ch;
    -- judged again now: only the token's own channel (review 1)
    select * into v_row from app.consent_preference_channels(v_token) c where c.channel = v_ch and c.own;
    if not found then
      v_result := 'refused';
    elsif not v_on then
      if app.consent_preference_withdraw(v_token.organization_id, v_token.link_id, v_ch, v_row.address_hash,
                                         coalesce(v_source, 'preferences'), 'דף העדפות') then
        v_result := 'saved';
      else
        v_result := 'unchanged';
      end if;
    elsif v_row.state = 'in' then
      v_result := 'unchanged';
    elsif not v_row.can_turn_on then
      -- an opt-out, an erasure block, the blocklist, a replaced link, a record gone or a read-only business: one answer
      v_result := 'refused';
    elsif v_token.confirm_consent_id is not null and v_link.token_hash = v_token.token_hash and v_ch = v_token.channel
          and coalesce(app.consent_confirmation_ok(v_token.organization_id, v_token.confirm_consent_id, v_link.lead_id,
                                                   v_link.contact_id, v_row.address_hash), false) then
      -- CAP-07 double opt-in: the confirmation token confirms its awaiting entry (the 'granted' copy, judged again under the
      -- blocklist's business lock by app.consent_confirmation_confirm); a refusal there is the same neutral answer
      begin
        v_result := app.consent_confirmation_confirm(v_token.organization_id, v_token.confirm_consent_id, v_link.lead_id,
                                                     v_link.contact_id, v_row.address_hash);
      exception when sqlstate 'P0001' then
        v_result := 'refused';
      end;
    else
      begin
        if v_row.state = 'out' then
          -- owner (231) ב: the person's own unsubscribe-link entries of this address and channel are marked removed (never
          -- deleted; any other entry made app.consent_preference_relist_ok answer no), under the blocklist's business lock
          perform pg_advisory_xact_lock(hashtextextended('consent_blocklist:' || v_token.organization_id::text, 0));
          if not coalesce(app.consent_preference_relist_ok(v_token.organization_id, v_ch, v_row.address_hash), false) then
            raise exception 'not the person''s own unsubscribe' using errcode = 'P0001', hint = 'consent:address_blocked';
          end if;
          with removed as (
            update public.consent_blocklist b
               set removed_at = now(), removed_reason = 'resubscribed', removed_by = v_staff
             where b.organization_id = v_token.organization_id and b.removed_at is null and b.reason = 'unsubscribe_link'
               and b.channel = v_ch and b.kind = app.consent_address_kind(v_ch) and b.address_hash = v_row.address_hash
            returning b.id)
          select count(*) into v_removed from removed;
          if v_removed > 0 then
            insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
            values (v_token.organization_id, null, 'consent_blocklist_remove', 'consent_blocklist', null,
                    jsonb_build_object('channel', v_ch, 'reason', 'resubscribed', 'removed', v_removed));
          end if;
        else
          -- owner (254) ב: a first consent ('unknown'; app.consent_preference_channels gives it only to a staff link within its
          -- 7 days). Judged again under the blocklist's business lock by the rule can_turn_on read: no opt-out, erasure block or
          -- blocklist entry of the address across the business (app.consent_address_locked), and marketing not suppressed
          -- (app.consent_suppressed false only; null = cannot check = refused). An entry committed meanwhile is seen here
          perform pg_advisory_xact_lock(hashtextextended('consent_blocklist:' || v_token.organization_id::text, 0));
          if v_source is null or v_row.address is null
             or coalesce(app.consent_address_locked(v_token.organization_id, v_link.lead_id, v_link.contact_id, v_ch, v_row.address), true)
             or app.consent_suppressed(v_token.organization_id, v_ch, v_row.address) is distinct from false then
            raise exception 'the address is not free' using errcode = 'P0001', hint = 'consent:address_blocked';
          end if;
        end if;
        insert into public.consents (organization_id, lead_id, contact_id, channel, state, source, method, wording, wording_version,
                                     recorded_by)
        values (v_token.organization_id, v_link.lead_id, v_link.contact_id, v_ch, 'granted', coalesce(v_source, 'preferences'), 'דף העדפות',
                app.preference_consent_wording(), app.preference_consent_version(), v_staff);
        v_result := 'saved';
      exception when sqlstate 'P0001' then
        -- app.consent_prepare refused it (a lock that appeared meanwhile): the same neutral answer
        v_result := 'refused';
      end;
    end if;
    v_results := v_results || jsonb_build_array(jsonb_build_object('channel', v_ch, 'result', v_result));
  end loop;
  return jsonb_build_object('status', 'saved', 'results', v_results);
end;
$function$;
revoke all on function public.consent_preferences_submit(text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.consent_preferences_submit(text, text, jsonb, text) to service_role;

-- ----------------------------------------------------------------------------
-- The columns that hold an app.jobs id (the jobs purge keeps a referenced job): 021630's list plus the confirmations
-- ----------------------------------------------------------------------------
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
    ('public.external_calendars', 'job_id'),
    ('public.messages', 'job_id'),
    ('public.recurring_charges', 'job_id'),
    ('public.webhook_deliveries', 'job_id'),
    -- not named *job_id*: WhatsApp wallet charges and refunds name their job here (app.whatsapp_balance_charge(.., p_job))
    ('app.whatsapp_balance_movements', 'ref_id')
$function$;
revoke all on function app.job_reference_columns() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- HEB-07: 021531's English rows plus the confirmation's two (27, 28), and its label for the owners' notice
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
          || 'If you did not ask, you can ignore this message: we will not send you marketing messages.' || chr(10) || chr(10) || '{שם העסק}')
  ) as d(n, notice_kind, channel, message_type, name, subject, body)
$function$;
revoke all on function app.english_notice_texts() from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app.english_template_missing(p_org uuid, p_kind text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_today date;
  v_label text;
  v_count integer := 0;
begin
  if p_org is null or p_kind is null then
    return 0;
  end if;
  v_label := case p_kind
    when 'meeting_confirm' then 'אישור פגישה'
    when 'meeting_moved' then 'הודעה על שינוי פגישה'
    when 'meeting_day' then 'תזכורת לפגישה יום לפני'
    when 'meeting_hour' then 'תזכורת לפגישה שעה לפני'
    when 'punch_card_low' then 'כרטיסייה: נשארו מעט כניסות'
    when 'punch_card_expiry' then 'כרטיסייה: התוקף מסתיים'
    when 'signature_reminder' then 'תזכורת לחתימה על מסמך'
    when 'quote_reminder' then 'תזכורת על הצעת מחיר'
    when 'collection_reminder' then 'תזכורת לתשלום'
    when 'review_request' then 'בקשה לביקורת'
    when 'instant_reply' then 'מענה מיידי לפנייה'
    when 'document_link' then 'שליחת מסמך ללקוח'
    when 'recurring_card_update' then 'עדכון אמצעי תשלום אחרי חיוב שנכשל'
    when 'consent_confirmation' then 'אישור הרשמה לדיוור'
  end;
  if v_label is null then
    return 0;
  end if;
  select (now() at time zone app.intake_zone(o.timezone))::date into v_today from public.organizations o where o.id = p_org;
  if not found then
    return 0;
  end if;
  -- review 6: a job never waits on another job's notice: whoever holds the business and kind tells; the rest skip
  if not pg_try_advisory_xact_lock(hashtextextended('english_missing:' || p_org::text || ':' || p_kind, 0)) then
    return 0;
  end if;
  insert into app.message_refusal_notices as r (organization_id, template_key, reason, notified_on)
  values (p_org, '00000000-0000-0000-0000-000000000000'::uuid, 'english_missing:' || p_kind, v_today)
  on conflict (organization_id, template_key, reason)
    do update set notified_on = excluded.notified_on where r.notified_on < excluded.notified_on;
  if not found then
    -- told already today
    return 0;
  end if;
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select m.organization_id, m.user_id, 'system', 'הודעה ללקוח לא נשלחה',
         format('הודעה מסוג "%s" לא נשלחה ללקוח שמעדיף אנגלית, כי אין לה תבנית פעילה באנגלית. בהגדרות, בתבניות הודעה, לחצו "הוספת תבנית באנגלית" לצד התבנית בעברית, או הפעילו את התבנית באנגלית אם היא כבויה.', v_label),
         'message_template', null
    from public.memberships m
   where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin');
  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;
revoke all on function app.english_template_missing(uuid, text) from public, anon, authenticated, service_role;

