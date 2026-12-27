-- =============================================================================
-- CAL-16 follow-up, owner's answer (960) ב (27 December 2026): a booking whose deposit was not paid is cancelled by itself
-- after a time the booking page sets (default 24 hours), with a message to the customer an hour before ("זו המטרה של מקדמה")
-- =============================================================================
-- No new public page, no new service-key function and no new job kind: the reminder is an OPS-04 `message.send` job of a NEW
-- SERVICE type 'booking_deposit' (the customer booked and the business asked for the deposit when they did; the message only
-- tells them the booking waits for it and offers nothing), sent by the existing email and SMS composers; the cancel is a pg_cron
-- sweep in the database.
--
-- * booking_pages.deposit_cancel_hours (1..168, default 24; people write it through column grants with the page; no key: it acts
--   only while the page asks for a deposit): how long after the booking an unpaid deposit cancels it.
-- * Which bookings (app.run_booking_deposit_sweep, pg_cron `crm-booking-deposit-cancel`, every 5 minutes): a planned meeting that
--   is not a block, made through a booking page (app.booking_manage_links), whose CAL-16 deposit link (meetings.deposit_link_id)
--   is still pending and already has the provider's page (hosted_url; until then nothing happens), in a writable business
--   holding booking_deposits, payments and payment_links. Its deadline is the link's creation (the booking's moment:
--   booking_submit makes the meeting and the link in one transaction) plus the page's hours AT THAT MOMENT: kept on the hold
--   opened when the booking is made (app.booking_deposit_hold_open, from triggers on public.meetings and
--   app.booking_manage_links, outcome 'pending'), so a later change of the page never moves an existing booking; only while the meeting starts after that deadline (a booking whose time comes before its deadline is never cancelled by
--   it) and still lies ahead. NEVER a paid link (the payment closes the link: status paid), never a booking the customer MOVED
--   through the personal link (the new meeting's own creation is later than the link it carried: m.created_at > l.created_at
--   + 1 second), never a cancelled or past one.
-- * An hour before the deadline (from deadline - 1 hour; or later, first thing, when the business comes back writable or
--   regains the keys), once per meeting: one reminder decided on the meeting's row of app.booking_deposit_holds (ids, codes
--   and times only; RLS on, no grants; cascades with the meeting and the link). The customer is the meeting's live contact, else
--   its live lead (CAL-12's rule); the channel is their preferred one when it can be used (email with an address, SMS with a
--   phone while app.sms_channel_open), else SMS, else email, else nothing ('no_address'). The template is the business's
--   active one of the type marked notice_kind 'deposit_reminder' (seeded once per business and channel when first needed,
--   app.booking_deposit_template_seeds, DRAFT wording 'deposit-draft-1'; a deleted one is not brought back; never past the 50
--   cap), in the customer's language (HEB-07 strict: app.template_locale_ok; English counterparts are rows 29 and 30 of
--   app.english_notice_texts; a missing English one tells the owners once a day, trigger booking_deposit_holds_english). The
--   job's payload is ids only, {channel, message_type, template_id, lead_id | contact_id, booking_deposit_id, event_at =
--   the meeting's start}: a reminder held by the business's sending hours waits in the queue, and the cancel waits for it.
-- * The composers' branch (app.email_compose_core / app.sms_compose_core: 021642's bodies plus two declarations, one branch and,
--   for email, the page in the clickable links) asks app.booking_deposit_refusal right before sending: the hold row is this
--   job's and still queued, the customer the same, the template still the system's marked one, the meeting planned at the same
--   link and still ahead, the link still pending with an https page and before its end, the keys held.
--   Fields: first name, business name and phone, the meeting's day and time, the deposit's amount and {קישור לתשלום} (a NEW merge
--   field of this type only), filled only with the provider's stored page.
-- * The cancel comes at the deadline, or an hour after the reminder ended (sent, or refused by the queue), whichever is later
--   (app.booking_deposit_cancel_at; a reminder still in the queue holds it; a customer with no usable address, or no template,
--   is cancelled at the deadline); never at or after the meeting's start (then it is left to staff). A reminder that stays queued
--   because no provider serves its channel holds the cancel until the meeting starts: the automatic cancel needs a working
--   channel. The channel is therefore chosen among the customer's usable ones by app.message_channel_asked (a worker asked for
--   it in the last day) first, and only when none is asked by the address order above. A reminder that fails to queue (an
--   error, or the template not sendable) is not a decision: the hold stays pending and is tried again after 15 minutes, then
--   an hour (`tries`, `retry_at`); after the third failed try nothing is cancelled automatically (`gave_up_at`): the booking
--   stays planned and the meeting's owner (else the active owners and admins) get one `system` notice that the reminder could
--   not be sent and the booking needs a decision by hand. The sweep then cancels the
--   meeting as the server (JWT claims set aside), marked in the transaction-local
--   `app.deposit_unpaid_cancel` (the meeting id, honoured only without a session): app.meetings_cancellation_policy (021714's
--   body plus one block) then cancels the pending link, as for any cancel, and records nothing else: the customer's side, no
--   fee, no late-cancel action and no refund (nothing was paid). The meeting's owner while an active non-viewer, else the
--   active owners and admins, get one `system` notice. Every other trigger of a cancelled meeting runs as for any cancel (the
--   waitlist's "time freed" notice, CAL-12's waiting messages refused).
-- * The sweep: one run at a time (try-lock); candidates only of businesses that can act (writable, the three keys) and only
--   those due now (a reminder to decide, or a cancel whose time came); the per-business cap (100) taken inside the query before
--   the run's limit (500), earliest deadlines first; each meeting in its own block under lock_timeout 2s (the caller's own
--   setting put back after); the meeting taken skip locked and its payment link for update nowait (a payment being recorded =
--   busy, left to the next run), both judged again after the locks; any failure one warning.
-- * message_templates_notice_kind_check, message_templates_message_type_check, the tie message_templates_booking_deposit_mark
--   and booking_pages_deposit_cancel_hours_range are added NOT VALID here and validated in 021777. app.job_payload_ok
--   (021697's body plus the key), app.job_reference_columns (021697's list plus the holds), app.english_notice_texts and
--   app.english_template_missing (021642's bodies plus the kind) are redefined from their latest bodies.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The template mark and type (validated in 021777)
-- ----------------------------------------------------------------------------
alter table public.message_templates
  drop constraint if exists message_templates_notice_kind_check,
  add constraint message_templates_notice_kind_check
    check (notice_kind is null or notice_kind in ('punch_card_low', 'punch_card_expiry',
                                                  'meeting_confirm', 'meeting_moved', 'meeting_day', 'meeting_hour',
                                                  'signature_reminder', 'instant_reply_open', 'instant_reply_closed',
                                                  'collection_reminder', 'review_request', 'quote_reminder',
                                                  'document_link', 'recurring_card_update', 'consent_confirmation',
                                                  'deposit_reminder')) not valid;
alter table public.message_templates
  drop constraint if exists message_templates_message_type_check,
  add constraint message_templates_message_type_check
    check (message_type in ('meeting_reminder', 'requested_document', 'collection', 'verification_code', 'punch_card_notice', 'instant_reply', 'consent_confirm', 'booking_deposit', 'review_request', 'marketing')) not valid;
-- the reminder is the system's own: the type and the mark go together (a person never writes notice_kind)
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'message_templates_booking_deposit_mark'
                    and conrelid = 'public.message_templates'::regclass) then
    alter table public.message_templates add constraint message_templates_booking_deposit_mark
      check ((message_type = 'booking_deposit') = (notice_kind is not distinct from 'deposit_reminder')) not valid;
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The type: 021642's lists plus booking_deposit (a service type), its merge field and its closed field list
-- ----------------------------------------------------------------------------
create or replace function app.message_types() returns text[]
language sql immutable
set search_path = ''
as $$ select array['meeting_reminder', 'requested_document', 'collection', 'verification_code', 'punch_card_notice', 'instant_reply', 'consent_confirm', 'booking_deposit', 'review_request', 'marketing']::text[] $$;
revoke all on function app.message_types() from public, anon, authenticated;

create or replace function app.service_message_types() returns text[]
language sql immutable
set search_path = ''
as $$ select array['meeting_reminder', 'requested_document', 'collection', 'verification_code', 'punch_card_notice', 'instant_reply', 'consent_confirm', 'booking_deposit']::text[] $$;
revoke all on function app.service_message_types() from public, anon, authenticated;
-- RVW-76: the partial index folds the service list into its predicate when it is built
reindex index app.jobs_service_due_idx;

-- 021642's list, plus {קישור לתשלום}, mirrored by MESSAGE_MERGE_FIELDS
create or replace function app.message_merge_fields() returns text[]
language sql immutable
set search_path = ''
as $$
  select array['שם פרטי', 'שם מלא', 'שם הנציג', 'שם העסק', 'תאריך', 'שעה', 'מסמך', 'סכום', 'מועד תשלום', 'קישור להצעה',
               'טלפון העסק', 'כתובת העסק', 'תוקף', 'תוכן העדכון', 'קישור הסרה', 'קוד אימות', 'שם הכרטיסייה', 'כניסות',
               'מיקום', 'קישור', 'שם המסמך', 'קישור לביקורת', 'קישור למסמך', 'קישור לעדכון כרטיס', 'קישור לאישור', 'קישור לתשלום']::text[]
$$;
revoke all on function app.message_merge_fields() from public, anon;

-- 021642's lists plus the deposit reminder's (mirrored by SERVICE_TYPE_FIELDS)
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
  end
$function$;
revoke all on function app.message_type_fields(text) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The page's hours (validated in 021777)
-- ----------------------------------------------------------------------------
alter table public.booking_pages add column if not exists deposit_cancel_hours integer not null default 24;
alter table public.booking_pages drop constraint if exists booking_pages_deposit_cancel_hours_range;
alter table public.booking_pages add constraint booking_pages_deposit_cancel_hours_range
  check (deposit_cancel_hours between 1 and 168) not valid;
grant insert (deposit_cancel_hours), update (deposit_cancel_hours) on public.booking_pages to authenticated;

-- ----------------------------------------------------------------------------
-- Tables (schema app, RLS on, no grants)
-- ----------------------------------------------------------------------------
-- one row per meeting the sweep decided about: the reminder (when, how, its job) and the cancel
create table if not exists app.booking_deposit_holds (
  id               uuid not null default gen_random_uuid() primary key,
  organization_id  uuid not null,
  meeting_id       uuid not null,
  link_id          uuid not null,
  lead_id          uuid,
  contact_id       uuid,
  due_at           timestamptz not null,
  -- the reminder's outcome; pending = opened at booking, no reminder decided yet; not_reminded = cancelled before any reminder was decided (the sweep first saw it after the deadline)
  outcome          text not null check (outcome in ('queued', 'no_customer', 'no_address', 'no_template', 'template', 'failed',
                                                    'not_reminded', 'pending')),
  job_id           uuid,
  job_channel      text check (job_channel in ('email', 'sms')),
  -- failed tries to queue the reminder (at most 3), the next try, and the end of trying (then never cancelled automatically)
  tries            integer not null default 0,
  retry_at         timestamptz,
  gave_up_at       timestamptz,
  cancelled_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, meeting_id),
  constraint booking_deposit_holds_meeting_fk foreign key (organization_id, meeting_id)
    references public.meetings (organization_id, id) on delete cascade,
  constraint booking_deposit_holds_link_fk foreign key (organization_id, link_id)
    references public.payment_links (organization_id, id) on delete cascade,
  constraint booking_deposit_holds_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete set null (lead_id),
  constraint booking_deposit_holds_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete set null (contact_id)
);
alter table app.booking_deposit_holds add column if not exists tries integer not null default 0;
alter table app.booking_deposit_holds add column if not exists retry_at timestamptz;
alter table app.booking_deposit_holds add column if not exists gave_up_at timestamptz;
create index if not exists booking_deposit_holds_link_idx on app.booking_deposit_holds (organization_id, link_id);
create index if not exists booking_deposit_holds_lead_idx on app.booking_deposit_holds (organization_id, lead_id);
create index if not exists booking_deposit_holds_contact_idx on app.booking_deposit_holds (organization_id, contact_id);
create index if not exists booking_deposit_holds_job_idx on app.booking_deposit_holds (job_id) where job_id is not null;
alter table app.booking_deposit_holds enable row level security;
revoke all on app.booking_deposit_holds from public, anon, authenticated, service_role;

-- a template seeded once per business and channel (a deleted one is not brought back)
create table if not exists app.booking_deposit_template_seeds (
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  channel          text not null check (channel in ('email', 'sms')),
  seeded_at        timestamptz not null default now(),
  primary key (organization_id, channel)
);
alter table app.booking_deposit_template_seeds enable row level security;
revoke all on app.booking_deposit_template_seeds from public, anon, authenticated, service_role;

-- the sweep's candidates: planned meetings with a deposit link
create index if not exists meetings_deposit_planned_idx on public.meetings (starts_at)
  where deposit_link_id is not null and status = 'planned';

-- ----------------------------------------------------------------------------
-- The DRAFT templates (= DEFAULT_BOOKING_DEPOSIT_TEMPLATES)
-- ----------------------------------------------------------------------------
create or replace function app.seed_booking_deposit_templates(p_org uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_channel text;
  v_name text;
  -- short: the business name at its cap, the amount and the provider's page stay near the 300-character service cap (the
  -- composer still refuses too_long)
  v_sms_body constant text := '{שם העסק}: התור ב-{תאריך} בשעה {שעה} מחכה למקדמה של {סכום}. בלי תשלום בשעה הקרובה התור יבוטל. לתשלום: {קישור לתשלום}';
  v_email_body constant text := 'שלום {שם פרטי},' || chr(10) || chr(10)
    || 'התור שלכם אצל {שם העסק} ב-{תאריך} בשעה {שעה} מחכה לתשלום המקדמה, {סכום}. אם המקדמה לא תשולם בשעה הקרובה, התור יבוטל והזמן יתפנה.' || chr(10) || chr(10)
    || 'לתשלום בדף המאובטח של ספק הסליקה: {קישור לתשלום}' || chr(10) || chr(10)
    || '{לשאלות - {טלפון העסק}}' || chr(10) || chr(10) || '{שם העסק}';
begin
  if p_org is null then
    return;
  end if;
  foreach v_channel in array array['sms', 'email'] loop
    continue when exists (select 1 from app.booking_deposit_template_seeds s
                           where s.organization_id = p_org and s.channel = v_channel);
    -- a marked template the business already holds counts as seeded
    if exists (select 1 from public.message_templates t
                where t.organization_id = p_org and t.notice_kind = 'deposit_reminder' and t.channel = v_channel) then
      insert into app.booking_deposit_template_seeds (organization_id, channel) values (p_org, v_channel)
      on conflict do nothing;
      continue;
    end if;
    v_name := case v_channel when 'email' then 'מקדמה שלא שולמה: תזכורת (אימייל)' else 'מקדמה שלא שולמה: תזכורת (SMS)' end;
    -- the cap's own lock (app.message_templates_cap), the count judged under it
    perform pg_advisory_xact_lock(hashtextextended('message_templates:' || p_org::text, 0));
    continue when (select count(*) from public.message_templates t where t.organization_id = p_org) >= 50;
    continue when exists (select 1 from public.message_templates t where t.organization_id = p_org and lower(t.name) = lower(v_name));
    begin
      insert into public.message_templates (organization_id, name, channel, message_type, subject, body, notice_kind, wording_version)
      values (p_org, v_name, v_channel, 'booking_deposit',
              case when v_channel = 'email' then 'התור שלכם אצל {שם העסק} מחכה למקדמה' end,
              case when v_channel = 'email' then v_email_body else v_sms_body end, 'deposit_reminder', 'deposit-draft-1');
      insert into app.booking_deposit_template_seeds (organization_id, channel) values (p_org, v_channel)
      on conflict do nothing;
    exception when others then
      raise warning 'deposit reminder template not seeded for business % (SQLSTATE %)', p_org, sqlstate;
    end;
  end loop;
end;
$$;
revoke all on function app.seed_booking_deposit_templates(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The meeting's customer as CAL-12 picks it (its live contact, else its live lead) and the reminder's channel
-- ----------------------------------------------------------------------------
create or replace function app.booking_deposit_customer(p_org uuid, p_meeting public.meetings,
                                                        out o_contact uuid, out o_lead uuid)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  select c.id into o_contact from public.contacts c
   where c.organization_id = p_org and c.id = p_meeting.contact_id and c.deleted_at is null;
  if o_contact is null then
    select l.id into o_lead from public.leads l
     where l.organization_id = p_org and l.id = p_meeting.lead_id and l.deleted_at is null;
  end if;
end;
$$;
revoke all on function app.booking_deposit_customer(uuid, public.meetings) from public, anon, authenticated, service_role;

create or replace function app.booking_deposit_channel(p_org uuid, p_contact uuid, p_lead uuid) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_email text;
  v_phone text;
  v_preferred text;
  v_sms boolean;
begin
  if p_contact is not null then
    select nullif(btrim(coalesce(c.email, '')), ''), c.phone_e164, c.preferred_channel into v_email, v_phone, v_preferred
      from public.contacts c where c.organization_id = p_org and c.id = p_contact;
  elsif p_lead is not null then
    select nullif(btrim(coalesce(l.email, '')), ''), l.phone_e164, l.preferred_channel into v_email, v_phone, v_preferred
      from public.leads l where l.organization_id = p_org and l.id = p_lead;
  else
    return null;
  end if;
  v_sms := v_phone is not null and coalesce(app.sms_channel_open(p_org), false);
  -- a channel a worker serves (asked in the last day) first: a reminder no provider sends would hold the cancel to the start
  if (v_sms and coalesce(app.message_channel_asked('sms'), false))
     <> (v_email is not null and coalesce(app.message_channel_asked('email'), false)) then
    return case when v_sms and coalesce(app.message_channel_asked('sms'), false) then 'sms' else 'email' end;
  end if;
  if v_preferred = 'email' and v_email is not null then
    return 'email';
  elsif v_preferred in ('sms', 'phone', 'whatsapp') and v_sms then
    return 'sms';
  elsif v_sms then
    return 'sms';
  elsif v_email is not null then
    return 'email';
  end if;
  return null;
end;
$$;
revoke all on function app.booking_deposit_channel(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Whether a waiting reminder may still go (the composers ask it right before sending); null = it may
-- ----------------------------------------------------------------------------
create or replace function app.booking_deposit_refusal(p_org uuid, p_job app.jobs, p_lead uuid, p_contact uuid,
                                                       p_template public.message_templates)
returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_hold app.booking_deposit_holds;
  v_meeting public.meetings;
  v_link public.payment_links;
begin
  select * into v_hold from app.booking_deposit_holds h
   where h.organization_id = p_org and h.job_id = p_job.id and h.id::text = (p_job.payload ->> 'booking_deposit_id');
  if v_hold.id is null or v_hold.outcome <> 'queued' or v_hold.cancelled_at is not null
     or v_hold.job_channel is distinct from (p_job.payload ->> 'channel') then
    return 'deposit_changed';
  end if;
  if v_hold.lead_id is distinct from p_lead or v_hold.contact_id is distinct from p_contact then
    return 'customer_changed';
  end if;
  if p_template.notice_kind is distinct from 'deposit_reminder' or p_template.message_type is distinct from 'booking_deposit' then
    return 'template_changed';
  end if;
  if not (coalesce(app.org_has_feature(p_org, 'booking_deposits'), false)
          and coalesce(app.org_has_feature(p_org, 'payments'), false)
          and coalesce(app.org_has_feature(p_org, 'payment_links'), false)) then
    return 'feature_off';
  end if;
  select * into v_meeting from public.meetings m where m.organization_id = p_org and m.id = v_hold.meeting_id;
  if v_meeting.id is null or v_meeting.status <> 'planned' or v_meeting.is_block
     or v_meeting.deposit_link_id is distinct from v_hold.link_id or v_meeting.starts_at <= now() then
    return 'meeting_changed';
  end if;
  select * into v_link from public.payment_links l where l.organization_id = p_org and l.id = v_hold.link_id;
  if v_link.status = 'paid' then
    return 'deposit_paid';
  end if;
  if v_link.id is null or v_link.status <> 'pending' or v_link.expires_at <= now()
     or v_link.hosted_url is null or v_link.hosted_url !~ '^https://[^[:space:]<>"'']+$' or char_length(v_link.hosted_url) > 2000 then
    return 'deposit_closed';
  end if;
  return null;
end;
$$;
revoke all on function app.booking_deposit_refusal(uuid, app.jobs, uuid, uuid, public.message_templates) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The hold is opened when the booking is made: its deadline (the link's creation + the page's hours THEN) is kept, so a later
-- change of the page's hours never moves an existing booking (review 7). Opened once both the meeting's deposit link and its
-- booking-page link exist (booking_submit writes them in one transaction, in either order); never fails the booking.
-- ----------------------------------------------------------------------------
create or replace function app.booking_deposit_hold_open(p_org uuid, p_meeting uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_link uuid;
  v_link_at timestamptz;
  v_hours integer;
begin
  select m.deposit_link_id into v_link from public.meetings m where m.organization_id = p_org and m.id = p_meeting;
  if v_link is null then
    return;
  end if;
  select p.deposit_cancel_hours into v_hours
    from app.booking_manage_links bl
    join public.booking_pages p on p.organization_id = bl.organization_id and p.id = bl.page_id
   where bl.organization_id = p_org and bl.meeting_id = p_meeting;
  if v_hours is null then
    return;
  end if;
  select l.created_at into v_link_at from public.payment_links l where l.organization_id = p_org and l.id = v_link;
  if v_link_at is null then
    return;
  end if;
  insert into app.booking_deposit_holds (organization_id, meeting_id, link_id, due_at, outcome)
  values (p_org, p_meeting, v_link, v_link_at + make_interval(hours => v_hours), 'pending')
  on conflict (organization_id, meeting_id) do nothing;
end;
$$;
revoke all on function app.booking_deposit_hold_open(uuid, uuid) from public, anon, authenticated, service_role;

-- one function per table (a row of the other table has no such column)
create or replace function app.booking_manage_links_deposit_hold() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.booking_deposit_hold_open(new.organization_id, new.meeting_id);
  return null;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'booking deposit hold not opened (SQLSTATE %)', sqlstate;
    return null;
end;
$$;
revoke all on function app.booking_manage_links_deposit_hold() from public, anon, authenticated, service_role;

create or replace function app.meetings_deposit_hold_row() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.booking_deposit_hold_open(new.organization_id, new.id);
  return null;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'booking deposit hold not opened (SQLSTATE %)', sqlstate;
    return null;
end;
$$;
revoke all on function app.meetings_deposit_hold_row() from public, anon, authenticated, service_role;

create or replace trigger meetings_zz_deposit_hold after insert or update of deposit_link_id on public.meetings
  for each row when (new.deposit_link_id is not null) execute function app.meetings_deposit_hold_row();
create or replace trigger booking_manage_links_deposit_hold after insert on app.booking_manage_links
  for each row execute function app.booking_manage_links_deposit_hold();

-- ----------------------------------------------------------------------------
-- The reminder: decided once per meeting, on the hold opened at booking (or made now for a booking made before this file)
-- ----------------------------------------------------------------------------
create or replace function app.booking_deposit_remind(p_org uuid, p_meeting public.meetings, p_link uuid, p_due timestamptz,
                                                      p_hold uuid)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id uuid := coalesce(p_hold, gen_random_uuid());
  v_customer record;
  v_channel text;
  v_locale text;
  v_template uuid;
  v_problem text;
  v_outcome text;
  v_job uuid;
  v_tries integer := 0;
  v_gave_up timestamptz;
  v_zone text;
  v_tell uuid[];
begin
  begin
    select * into v_customer from app.booking_deposit_customer(p_org, p_meeting);
    if v_customer.o_contact is null and v_customer.o_lead is null then
      v_outcome := 'no_customer';
    else
      v_channel := app.booking_deposit_channel(p_org, v_customer.o_contact, v_customer.o_lead);
      if v_channel is null then
        v_outcome := 'no_address';
      end if;
    end if;
    if v_outcome is null then
      perform app.seed_booking_deposit_templates(p_org);
      v_locale := app.customer_locale(p_org, v_customer.o_contact, v_customer.o_lead);
      -- HEB-07 (685) ב: an English customer only from an English template, everyone else never from one
      select t.id into v_template
        from public.message_templates t
       where t.organization_id = p_org and t.channel = v_channel and t.is_active
         and t.message_type = 'booking_deposit' and t.notice_kind = 'deposit_reminder'
         and app.template_locale_ok(t.locale, v_locale)
       order by t.created_at, t.id
       limit 1;
      if v_template is null then
        v_outcome := 'no_template';
      else
        v_problem := app.message_template_sendable(p_org, v_template);
        if v_problem is not null then
          perform app.message_send_refused(p_org, v_template, v_problem);
          v_outcome := 'template';
        end if;
      end if;
    end if;
    if v_outcome is null then
      -- review 4: the job may wait in the queue (sending hours) up to the meeting's start; the cancel waits for it
      v_job := app.enqueue_job(
        p_org, 'message.send',
        jsonb_build_object('channel', v_channel, 'message_type', 'booking_deposit', 'template_id', v_template,
                           'booking_deposit_id', v_id,
                           'event_at', to_char(p_meeting.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
          || case when v_customer.o_contact is not null then jsonb_build_object('contact_id', v_customer.o_contact)
                  else jsonb_build_object('lead_id', v_customer.o_lead) end);
      v_outcome := 'queued';
    end if;
  exception
    when deadlock_detected or serialization_failure or lock_not_available then
      raise;
    when others then
      raise warning 'deposit reminder of meeting % failed (SQLSTATE %)', p_meeting.id, sqlstate;
      v_outcome := 'failed';
      v_job := null;
  end;
  -- (delta review) a reminder that failed to queue is not a decision: tried again after 15 minutes, then an hour; after the
  -- third failed try the hold ends without any automatic cancel and staff are told once
  if v_outcome in ('failed', 'template') then
    select h.tries into v_tries from app.booking_deposit_holds h where h.organization_id = p_org and h.meeting_id = p_meeting.id;
    v_tries := coalesce(v_tries, 0) + 1;
    if v_tries < 3 then
      insert into app.booking_deposit_holds (id, organization_id, meeting_id, link_id, lead_id, contact_id, due_at, outcome, tries,
                                             retry_at)
      values (v_id, p_org, p_meeting.id, p_link, v_customer.o_lead, v_customer.o_contact, p_due, 'pending', v_tries,
              now() + case when v_tries = 1 then interval '15 minutes' else interval '1 hour' end)
      on conflict (organization_id, meeting_id) do update
         set lead_id = excluded.lead_id, contact_id = excluded.contact_id, tries = excluded.tries, retry_at = excluded.retry_at,
             updated_at = now()
       where app.booking_deposit_holds.outcome = 'pending';
      return 'retry';
    end if;
    v_gave_up := now();
  end if;
  insert into app.booking_deposit_holds (id, organization_id, meeting_id, link_id, lead_id, contact_id, due_at, outcome, job_id,
                                         job_channel, tries, gave_up_at)
  values (v_id, p_org, p_meeting.id, p_link, v_customer.o_lead, v_customer.o_contact, p_due, v_outcome, v_job,
          case when v_job is not null then v_channel end, v_tries, v_gave_up)
  on conflict (organization_id, meeting_id) do update
     set lead_id = excluded.lead_id, contact_id = excluded.contact_id, outcome = excluded.outcome, job_id = excluded.job_id,
         job_channel = excluded.job_channel, tries = greatest(app.booking_deposit_holds.tries, excluded.tries),
         retry_at = null, gave_up_at = excluded.gave_up_at, updated_at = now()
   where app.booking_deposit_holds.outcome = 'pending';
  if v_gave_up is not null then
    -- the meeting's owner while an active non-viewer; else the active owners and admins
    select array_agg(m.user_id) into v_tell from public.memberships m
     where m.organization_id = p_org and m.status = 'active'
       and ((p_meeting.owner_id is not null and m.user_id = p_meeting.owner_id and m.role <> 'viewer')
            or (not exists (select 1 from public.memberships r
                             where r.organization_id = p_org and r.user_id = p_meeting.owner_id
                               and r.status = 'active' and r.role <> 'viewer')
                and m.role in ('owner', 'admin')));
    v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = p_org));
    insert into public.notifications (organization_id, user_id, type, title, body)
    select p_org, u, 'system', 'תזכורת המקדמה לא נשלחה',
           left('לא הצלחנו לשלוח ללקוח את התזכורת על המקדמה לתור ל-'
                || to_char(p_meeting.starts_at at time zone v_zone, 'DD.MM.YYYY HH24:MI')
                || '. התור לא בוטל, וצריך להחליט עליו ידנית.', 1000)
      from unnest(coalesce(v_tell, '{}'::uuid[])) u;
    return 'gave_up';
  end if;
  return v_outcome;
end;
$$;
revoke all on function app.booking_deposit_remind(uuid, public.meetings, uuid, timestamptz, uuid) from public, anon, authenticated, service_role;

-- HEB-07 (678) ב: no English template for an English customer: the owners are told once a day (021467's rule)
create or replace function app.booking_deposit_holds_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.english_template_tell(new.organization_id, array['deposit_reminder'], 'deposit_reminder',
                                    array['sms', 'email'], app.sms_channel_open(new.organization_id), new.contact_id, new.lead_id,
                                    null, false);
  return null;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'booking_deposit_holds_english: % (meeting %)', sqlstate, new.meeting_id;
    return null;
end;
$$;
revoke all on function app.booking_deposit_holds_english() from public, anon, authenticated, service_role;
create or replace trigger booking_deposit_holds_english after insert or update of outcome on app.booking_deposit_holds
  for each row when (new.outcome = 'no_template') execute function app.booking_deposit_holds_english();

-- When the cancel may happen (null = not now and maybe never: the reminder still waits in the queue): the deadline, or an hour
-- after the reminder ended (sent, or refused by the queue), whichever is later (review 4). A reminder that was never queued
-- (no customer, no usable address, no template) cancels at the deadline.
create or replace function app.booking_deposit_cancel_at(p_hold app.booking_deposit_holds) returns timestamptz
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_status text;
  v_finished timestamptz;
begin
  if p_hold.id is null or p_hold.outcome = 'pending' or p_hold.gave_up_at is not null then
    return null;
  end if;
  if p_hold.outcome <> 'queued' or p_hold.job_id is null then
    return p_hold.due_at;
  end if;
  select j.status, j.finished_at into v_status, v_finished from app.jobs j where j.id = p_hold.job_id;
  if v_status in ('queued', 'running', 'failed') then
    return null;
  end if;
  return greatest(p_hold.due_at, coalesce(v_finished, p_hold.updated_at) + interval '1 hour');
end;
$$;
revoke all on function app.booking_deposit_cancel_at(app.booking_deposit_holds) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The cancel: as the server, marked for the cancellation policy, and one notice
-- ----------------------------------------------------------------------------
create or replace function app.booking_deposit_cancel(p_org uuid, p_meeting public.meetings, p_link uuid, p_due timestamptz)
returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_claims text;
  v_sub text;
  v_mark text;
  v_done boolean := false;
  v_zone text;
  v_tell uuid[];
begin
  v_claims := current_setting('request.jwt.claims', true);
  v_sub := current_setting('request.jwt.claim.sub', true);
  v_mark := current_setting('app.deposit_unpaid_cancel', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('app.deposit_unpaid_cancel', p_meeting.id::text, true);
  begin
    update public.meetings m set status = 'cancelled'
     where m.organization_id = p_org and m.id = p_meeting.id and m.status = 'planned' and m.deposit_link_id = p_link;
    v_done := found;
  exception when others then
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
    perform set_config('app.deposit_unpaid_cancel', coalesce(v_mark, ''), true);
    raise;
  end;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  perform set_config('app.deposit_unpaid_cancel', coalesce(v_mark, ''), true);
  if not v_done then
    return false;
  end if;
  insert into app.booking_deposit_holds (organization_id, meeting_id, link_id, lead_id, contact_id, due_at, outcome, cancelled_at)
  values (p_org, p_meeting.id, p_link, null, null, p_due, 'not_reminded', now())
  on conflict (organization_id, meeting_id) do update set cancelled_at = now(), updated_at = now();
  -- the meeting's owner while an active non-viewer; else the active owners and admins
  select array_agg(m.user_id) into v_tell from public.memberships m
   where m.organization_id = p_org and m.status = 'active'
     and ((p_meeting.owner_id is not null and m.user_id = p_meeting.owner_id and m.role <> 'viewer')
          or (not exists (select 1 from public.memberships r
                           where r.organization_id = p_org and r.user_id = p_meeting.owner_id
                             and r.status = 'active' and r.role <> 'viewer')
              and m.role in ('owner', 'admin')));
  v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = p_org));
  insert into public.notifications (organization_id, user_id, type, title, body)
  select p_org, u, 'system', 'תור בוטל: המקדמה לא שולמה',
         left('התור ל-' || to_char(p_meeting.starts_at at time zone v_zone, 'DD.MM.YYYY HH24:MI')
              || ' בוטל, כי המקדמה לא שולמה בזמן שנקבע בדף קביעת התור. הזמן התפנה.', 1000)
    from unnest(coalesce(v_tell, '{}'::uuid[])) u;
  return true;
end;
$$;
revoke all on function app.booking_deposit_cancel(uuid, public.meetings, uuid, timestamptz) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- One meeting: judged again under its locks (the meeting skip locked, the link nowait), then reminded or cancelled.
-- Answers busy | closed | off | waiting | cancelled | the reminder's outcome.
-- ----------------------------------------------------------------------------
create or replace function app.booking_deposit_step(p_org uuid, p_meeting uuid, p_due timestamptz) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_m public.meetings;
  v_link public.payment_links;
  v_hold app.booking_deposit_holds;
  v_due timestamptz := p_due;
  v_cancel_at timestamptz;
begin
  select * into v_m from public.meetings m where m.organization_id = p_org and m.id = p_meeting for update skip locked;
  if v_m.id is null then
    return 'busy';
  end if;
  if v_m.status <> 'planned' or v_m.is_block or v_m.deposit_link_id is null or v_m.starts_at <= now() then
    return 'closed';
  end if;
  -- review 3: the link under its own lock, never waited on (a payment being recorded holds it: try again next run), and
  -- judged again after the lock
  begin
    select * into v_link from public.payment_links l where l.organization_id = p_org and l.id = v_m.deposit_link_id
       for update nowait;
  exception when lock_not_available then
    return 'busy';
  end;
  -- never a paid booking, never a link that is not waiting, never a moved booking (its own creation came after the link)
  if v_link.id is null or v_link.status <> 'pending' or v_m.created_at > v_link.created_at + interval '1 second' then
    return 'closed';
  end if;
  -- review 8: the customer never had a payment page yet: nothing until the provider made it
  if v_link.hosted_url is null then
    return 'waiting';
  end if;
  if not coalesce(app.org_writable(p_org), false)
     or not (coalesce(app.org_has_feature(p_org, 'booking_deposits'), false)
             and coalesce(app.org_has_feature(p_org, 'payments'), false)
             and coalesce(app.org_has_feature(p_org, 'payment_links'), false)) then
    return 'off';
  end if;
  select * into v_hold from app.booking_deposit_holds h where h.organization_id = p_org and h.meeting_id = p_meeting for update;
  if v_hold.cancelled_at is not null or v_hold.gave_up_at is not null then
    return 'closed';
  end if;
  -- the deadline kept on the hold when the booking was made (review 7)
  if v_hold.id is not null then
    v_due := v_hold.due_at;
  end if;
  if v_due >= v_m.starts_at then
    return 'closed';
  end if;
  -- the reminder first, always (also when the business came back late): from an hour before the deadline
  if v_hold.id is null or v_hold.outcome = 'pending' then
    if v_hold.retry_at is not null and now() < v_hold.retry_at then
      return 'waiting';
    end if;
    if now() >= v_due - interval '1 hour' then
      return app.booking_deposit_remind(p_org, v_m, v_link.id, v_due, v_hold.id);
    end if;
    return 'waiting';
  end if;
  v_cancel_at := app.booking_deposit_cancel_at(v_hold);
  if v_cancel_at is null or now() < v_cancel_at then
    return 'waiting';
  end if;
  -- never after the start: left to staff
  if v_cancel_at >= v_m.starts_at then
    return 'closed';
  end if;
  if app.booking_deposit_cancel(p_org, v_m, v_link.id, v_due) then
    return 'cancelled';
  end if;
  return 'closed';
end;
$$;
revoke all on function app.booking_deposit_step(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The sweep (pg_cron crm-booking-deposit-cancel)
-- ----------------------------------------------------------------------------
create or replace function app.run_booking_deposit_sweep(p_limit integer default 500, p_per_org integer default 100)
returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_done integer := 0;
  v_result text;
  v_lock text := current_setting('lock_timeout');
begin
  if not pg_try_advisory_xact_lock(hashtextextended('booking_deposit_sweep', 0)) then
    return 0;
  end if;
  perform set_config('lock_timeout', '2s', true);
  for v_row in
    with cand as (
      select m.organization_id as org, m.id as meeting_id, m.starts_at, h.id as hold_id, h.outcome,
             coalesce(h.due_at, l.created_at + make_interval(hours => coalesce(p.deposit_cancel_hours, 24))) as due_at,
             j.status as job_status, j.finished_at, h.updated_at as hold_updated_at, h.retry_at, h.gave_up_at
        from public.meetings m
        join public.payment_links l on l.organization_id = m.organization_id and l.id = m.deposit_link_id
        join app.booking_manage_links bl on bl.organization_id = m.organization_id and bl.meeting_id = m.id
        left join public.booking_pages p on p.organization_id = bl.organization_id and p.id = bl.page_id
        left join app.booking_deposit_holds h on h.organization_id = m.organization_id and h.meeting_id = m.id
        left join app.jobs j on j.id = h.job_id
       where m.deposit_link_id is not null and m.status = 'planned' and not m.is_block
         and m.starts_at > now()
         and l.status = 'pending' and l.hosted_url is not null
         and m.created_at <= l.created_at + interval '1 second'
         and h.cancelled_at is null and h.gave_up_at is null
    ),
    due as (
      select c.*,
             case when c.outcome = 'queued' then greatest(c.due_at, coalesce(c.finished_at, c.hold_updated_at) + interval '1 hour')
                  else c.due_at end as cancel_at
        from cand c
       where c.due_at < c.starts_at
    ),
    ready as (
      select d.* from due d
       where (coalesce(d.outcome, 'pending') = 'pending' and d.due_at - interval '1 hour' <= now()
              and (d.retry_at is null or d.retry_at <= now()))
          or (d.outcome is not null and d.outcome <> 'pending'
              and coalesce(d.job_status, '') not in ('queued', 'running', 'failed')
              and d.cancel_at <= now() and d.cancel_at < d.starts_at)
    ),
    -- review 5: only businesses that can act, judged once each, before the caps
    orgs as (
      select o.org from (select distinct r.org from ready r) o
       where coalesce(app.org_writable(o.org), false)
         and coalesce(app.org_has_feature(o.org, 'booking_deposits'), false)
         and coalesce(app.org_has_feature(o.org, 'payments'), false)
         and coalesce(app.org_has_feature(o.org, 'payment_links'), false)
    ),
    ranked as (
      select r.org, r.meeting_id, r.due_at,
             row_number() over (partition by r.org order by r.due_at, r.meeting_id) as n
        from ready r join orgs o on o.org = r.org
    )
    select k.org, k.meeting_id, k.due_at from ranked k
     where k.n <= greatest(coalesce(p_per_org, 100), 0)
     order by k.due_at, k.meeting_id
     limit greatest(coalesce(p_limit, 500), 0)
  loop
    begin
      v_result := app.booking_deposit_step(v_row.org, v_row.meeting_id, v_row.due_at);
      if v_result in ('cancelled', 'queued', 'no_customer', 'no_address', 'no_template', 'gave_up') then
        v_done := v_done + 1;
      end if;
    exception when others then
      raise warning 'booking deposit sweep: meeting % (SQLSTATE %)', v_row.meeting_id, sqlstate;
    end;
  end loop;
  -- review 10: the caller's own lock_timeout back
  perform set_config('lock_timeout', v_lock, true);
  return v_done;
end;
$$;
revoke all on function app.run_booking_deposit_sweep(integer, integer) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The job's payload: 021697's body plus booking_deposit_id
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
                               'booking_deposit_id'))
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

-- The columns that hold an app.jobs id: 021697's list plus the holds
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
-- The composers: 021642's bodies plus the deposit reminder's branch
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
-- HEB-07: 021642's English rows plus the reminder's two (29, 30), and its label for the owners' notice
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
          || 'To pay on the clearing provider''s secure page: {קישור לתשלום}' || chr(10) || chr(10) || '{Questions - {טלפון העסק}}' || chr(10) || chr(10) || '{שם העסק}')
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
    when 'deposit_reminder' then 'תזכורת על מקדמה שלא שולמה'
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

-- ----------------------------------------------------------------------------
-- The cancellation policy: 021714's body plus the unpaid deposit's cancel
-- ----------------------------------------------------------------------------
create or replace function app.meetings_cancellation_policy() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_event public.meeting_policy_events;
  v_policy public.cancellation_policies;
  v_kind text;
  v_action text;
  v_card uuid;
  v_use uuid;
  v_task uuid;
  v_note text;
  v_deposit public.payment_links;
  v_kept boolean := false;
  v_refund integer;
  v_refund_task uuid;
  v_zone text;
  v_when text;
  v_claims text;
  v_claim_sub text;
begin
  if new.status is not distinct from old.status then
    return null;
  end if;
  -- a customer's move through the personal link (booking_manage_change) is not a cancel: nothing here. The mark names the old
  -- meeting and is honoured only without a session (the service route); a signed-in person never carries it.
  if auth.uid() is null and current_setting('app.booking_move_from', true) = new.id::text then
    return null;
  end if;
  -- leaving cancelled or no_show: the live event ends (its entry back, its open task cancelled)
  if old.status in ('cancelled', 'no_show') then
    for v_event in select * from public.meeting_policy_events e
                    where e.organization_id = new.organization_id and e.meeting_id = new.id and e.enrollment_id is null
                      and e.waived_at is null and e.ended_at is null loop
      perform app.meeting_policy_event_end(v_event, null);
    end loop;
  end if;
  if old.status <> 'planned' or new.is_block or new.status not in ('cancelled', 'no_show') then
    return null;
  end if;

  -- a deposit still waiting for payment cannot be paid once the meeting is cancelled or missed: the link is cancelled through
  -- the payment links' server path (closed_reason source_closed), as the server with no person
  if new.deposit_link_id is not null then
    select * into v_deposit from public.payment_links l
     where l.organization_id = new.organization_id and l.id = new.deposit_link_id;
    if v_deposit.status = 'pending' then
      v_claims := current_setting('request.jwt.claims', true);
      v_claim_sub := current_setting('request.jwt.claim.sub', true);
      if v_claims is not null then
        perform set_config('request.jwt.claims', '', true);
      end if;
      if v_claim_sub is not null then
        perform set_config('request.jwt.claim.sub', '', true);
      end if;
      perform set_config('app.payment_link_server', 'on', true);
      begin
        update public.payment_links l set status = 'cancelled'
         where l.organization_id = new.organization_id and l.id = new.deposit_link_id and l.status = 'pending';
      exception when others then
        if sqlstate in ('40P01', '40001', '55P03') then
          raise;
        end if;
        raise warning 'PKG-04: the deposit link of meeting % was not cancelled: % (%)', new.id, sqlerrm, sqlstate;
      end;
      perform set_config('app.payment_link_server', '', true);
      if v_claims is not null then
        perform set_config('request.jwt.claims', v_claims, true);
      end if;
      if v_claim_sub is not null then
        perform set_config('request.jwt.claim.sub', v_claim_sub, true);
      end if;
    end if;
    if v_deposit.status is distinct from 'paid' then
      v_deposit := null;
    end if;
  end if;

  -- CAL-16 follow-up (owner (960) ב): the automatic cancel of a booking whose deposit was not paid in time (the sweep,
  -- app.run_booking_deposit_sweep) is the customer's side and takes no fee: the pending link is cancelled above, nothing else.
  -- The mark names the meeting and is honoured only without a session (the sweep runs with none).
  if auth.uid() is null and current_setting('app.deposit_unpaid_cancel', true) = new.id::text then
    return null;
  end if;

  if not app.org_writable(new.organization_id) then
    return null;
  end if;
  v_policy := app.cancellation_policy_of(new.organization_id);
  -- the kind of the move. The policy acts by itself only on the customer's cancel (no session: the personal booking link) and on
  -- a no-show; a cancel by a signed-in person records nothing automatic, but a paid deposit still gets a refund task
  if new.status = 'no_show' then
    v_kind := 'no_show';
  elsif auth.uid() is not null then
    v_kind := 'staff_cancel';
  elsif v_policy.id is not null and now() >= new.starts_at - make_interval(hours => v_policy.late_hours) then
    v_kind := 'late_cancel';
  else
    v_kind := 'early_cancel';
  end if;
  v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = new.organization_id));
  v_when := to_char(new.starts_at at time zone v_zone, 'DD.MM.YYYY HH24:MI');

  if v_kind in ('early_cancel', 'staff_cancel') then
    -- a paid deposit of a meeting cancelled in time, or by the business, goes back to the customer: a task for the meeting's owner
    if v_deposit.id is null or not coalesce(app.org_has_feature(new.organization_id, 'booking_deposits'), false)
       or exists (select 1 from public.meeting_policy_events e
                   where e.organization_id = new.organization_id and e.meeting_id = new.id and e.enrollment_id is null
                     and e.waived_at is null and e.ended_at is null) then
      return null;
    end if;
    v_task := app.cancellation_policy_task(new.organization_id, new.owner_id, new.contact_id, new.lead_id,
                'להחזיר מקדמה: ' || app.policy_amount_text(v_deposit.amount_agorot::integer),
                'הפגישה מ-' || v_when
                  || case when v_kind = 'staff_cancel' then ' בוטלה על ידי העסק' else ' בוטלה בזמן' end
                  || ', ולפי מדיניות הביטול המקדמה מוחזרת ללקוח. ההחזר נעשה מכרטיס התשלום.');
    insert into public.meeting_policy_events (organization_id, meeting_id, kind, action, contact_id, lead_id, fee_agorot, task_id)
    values (new.organization_id, new.id, v_kind, 'refund_deposit', new.contact_id, new.lead_id,
            v_deposit.amount_agorot::integer, v_task);
    return null;
  end if;

  if v_policy.id is null then
    return null;
  end if;
  v_action := case when v_kind = 'no_show' then v_policy.no_show_action else v_policy.late_cancel_action end;
  if new.contact_id is null and new.lead_id is null then
    return null;
  end if;
  -- the deposit is kept only when the action is a fee: with no action, or with an entry used, a paid deposit goes back
  if v_deposit.id is not null and v_action <> 'fee' and coalesce(app.org_has_feature(new.organization_id, 'booking_deposits'), false) then
    v_refund := v_deposit.amount_agorot::integer;
  end if;
  if v_action = 'none' and v_refund is null then
    return null;
  end if;
  -- one live event per meeting
  if exists (select 1 from public.meeting_policy_events e
              where e.organization_id = new.organization_id and e.meeting_id = new.id and e.enrollment_id is null
                and e.waived_at is null and e.ended_at is null) then
    return null;
  end if;

  if v_action = 'use_entry' then
    v_card := app.punch_card_for_meeting(new.organization_id, new.contact_id, new.meeting_type_id, new.starts_at);
    if v_card is not null and not exists (select 1 from public.punch_card_uses u
                                           where u.organization_id = new.organization_id and u.meeting_id = new.id
                                             and u.returned_at is null) then
      insert into public.punch_card_uses (organization_id, card_id, meeting_id, used_on, policy_kind)
      values (new.organization_id, v_card, new.id, (new.starts_at at time zone v_zone)::date, v_kind)
      returning id into v_use;
    else
      v_note := case when new.contact_id is null then 'no_person' else 'no_card' end;
    end if;
  else
    if v_deposit.id is not null then
      v_kept := true;
    else
      v_task := app.cancellation_policy_task(new.organization_id, new.owner_id, new.contact_id, new.lead_id,
                  case when v_kind = 'no_show' then 'דמי אי-הגעה: ' else 'דמי ביטול מאוחר: ' end
                    || app.policy_amount_text(v_policy.fee_agorot),
                  case when v_kind = 'no_show' then 'הלקוח לא הגיע לפגישה מ-' else 'הפגישה מ-' end || v_when
                    || case when v_kind = 'no_show' then '' else ' בוטלה מאוחר' end
                    || '. לפי מדיניות הביטול של העסק יש לגבות דמי ביטול.');
    end if;
  end if;
  if v_refund is not null then
    v_refund_task := app.cancellation_policy_task(new.organization_id, new.owner_id, new.contact_id, new.lead_id,
                       'להחזיר מקדמה: ' || app.policy_amount_text(v_refund),
                       case when v_kind = 'no_show' then 'הלקוח לא הגיע לפגישה מ-' || v_when
                            else 'הפגישה מ-' || v_when || ' בוטלה מאוחר' end
                         || case when v_action = 'use_entry' then ', ונוצלה כניסה מהכרטיסייה' else '' end
                         || '. לפי מדיניות הביטול של העסק המקדמה מוחזרת ללקוח. ההחזר נעשה מכרטיס התשלום.');
  end if;
  if v_action = 'none' then
    -- no action of the policy: the event records the refund alone, as an early cancel's
    insert into public.meeting_policy_events (organization_id, meeting_id, kind, action, contact_id, lead_id, fee_agorot, task_id,
                                              deposit_refund_agorot, refund_task_id)
    values (new.organization_id, new.id, v_kind, 'refund_deposit', new.contact_id, new.lead_id, v_refund, v_refund_task,
            v_refund, null);
    return null;
  end if;
  insert into public.meeting_policy_events (organization_id, meeting_id, kind, action, contact_id, lead_id,
                                            punch_card_use_id, fee_agorot, deposit_kept, task_id, note,
                                            deposit_refund_agorot, refund_task_id)
  values (new.organization_id, new.id, v_kind, v_action, new.contact_id, new.lead_id, v_use,
          case when v_action = 'fee' then case when v_kept then v_deposit.amount_agorot::integer else v_policy.fee_agorot end end,
          v_kept, v_task, v_note, v_refund, v_refund_task);
  return null;
end;
$$;
revoke all on function app.meetings_cancellation_policy() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-booking-deposit-cancel', '3-58/5 * * * *', 'select app.run_booking_deposit_sweep();');
  end if;
end;
$$;

notify pgrst, 'reload schema';
