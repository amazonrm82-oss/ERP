-- =============================================================================
-- HEB-07 part two: the messages the system sends to a customer go in the customer's language (owner's answer (533) ב:
-- Hebrew and English only; the English texts are DRAFT until the owner or the lawyer edits them)
-- =============================================================================
-- The language is the customer's CON-10 preference (contacts.preferred_locale / leads.preferred_locale): 'en' = English,
-- anything else (empty, Arabic, Russian and the rest) = Hebrew, as app.customer_locale (021464).
--
-- * Server-chosen templates (every notice_kind the system picks itself): the eight choosers take an active template whose
--   locale is 'en' first for a customer who prefers English, and NEVER take an English template for anyone else
--   (app.template_locale_ok). An English customer with no usable English template on a channel gets today's (Hebrew)
--   choice. The channel order of each chooser is unchanged and comes first. Choosers redefined with one filter line and one
--   order key (bodies otherwise as built before this file): app.meeting_customer_template (CAL-12),
--   app.punch_card_notice_template (PKG-03), app.signature_customer_template (SGN-03), app.quote_reminder_template
--   (QUO-18), app.collection_customer_message (COL-07), app.review_request_person (RET-02), app.instant_reply_queue (SPD-04)
--   and, for DOC-15's document link, the new app.document_message_template_for(org, channel, contact) (the old two-argument
--   app.document_message_template is now its wrapper with no customer = Hebrew), called by app.document_message_enqueue and
--   app.document_message_auto (one line each).
-- * Person-chosen templates (card send, automation steps, the quote screen) are unchanged: the person picks.
-- * English DRAFT seeds (wording_version 'en-draft-1'): for each notice_kind and channel the business holds a Hebrew
--   server-seeded template of, ONE English counterpart (app.english_notice_texts()), and only once a live lead or contact
--   of the business prefers English, so a business with no English customer gets nothing new in its list. Seeded by plain
--   AFTER triggers (never deferred: a pending trigger event would block a later ALTER TABLE in the same transaction) when a
--   Hebrew marked template is inserted and when a lead or contact is saved preferring English; and once below for the
--   businesses that already have such a customer. Only for a business that exists and is writable (app.org_writable). On
--   every path only while the business holds fewer than 40 templates (review 2): 10 places stay for the Hebrew seeders and
--   the owner, so an anonymous English form lead can never fill the list. Each is added at most once
--   (app.english_template_seeds; an English template the business already holds counts as seeded), so a deleted one is
--   never brought back; a business with nothing left to seed returns before any lock (review 4); the cap's own advisory
--   lock is taken only right before an insert, the count judged again under it; a name already taken skips it until the
--   next try. Every insert in its own block; a seed never fails the write that woke it.
-- * A person cannot change the language of a template the system chooses (one with notice_kind): trigger
--   message_templates_notice_locale, hint message_template:notice_locale (review 3), so a Hebrew notice template is never
--   silently withheld from Hebrew customers. The server's own writes (seeds) are not judged.
-- * Accepted (review 6): the language is judged when the message is queued (the choosers), not again when it is sent; a
--   customer who changes language between the two gets the template chosen at queue time.
-- * Marketing envelope in English (review 1): the prefix keeps the word the law requires, "פרסומת | Advertisement: " (DRAFT
--   until the owner answers question 668); never doubled when the text already starts with "פרסומת" or "Advertisement" in
--   any letter case.
-- * The composers (app.email_compose_core, app.sms_compose_core; tests 367 and 352 pin them) change in two places only,
--   both reached only when the template's locale is 'en': the values the system writes in words (dates, punch card
--   entries, document names) are put in English (app.message_values_english), and a marketing type gets the envelope in
--   English (app.email_marketing_subject_en / _body_en, app.sms_marketing_envelope_en = marketingEnvelope() with locale
--   'en'; shared fixture tests/unit/fixtures/marketing-envelope.json). A Hebrew template goes out byte for byte as before.
-- No statement starts with drop; nothing is deleted; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The one rule: an English template only for a customer who prefers English
-- ----------------------------------------------------------------------------
create or replace function app.template_locale_ok(p_template_locale text, p_customer_locale text) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_template_locale is distinct from 'en' or p_customer_locale is not distinct from 'en'
$$;
revoke all on function app.template_locale_ok(text, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The values the system writes in words, in English for an English template (the composers' fill values; any other value
-- and any value of another shape is returned unchanged)
-- ----------------------------------------------------------------------------
create or replace function app.message_values_english(p_values jsonb) returns jsonb
language plpgsql immutable
set search_path = ''
as $$
declare
  v_values jsonb := coalesce(p_values, '{}'::jsonb);
  v_key text;
  v_text text;
  v_match text[];
  v_weekdays constant text[] := array['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
  v_weekdays_en constant text[] := array['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  v_months constant text[] := array['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר',
                                    'נובמבר', 'דצמבר'];
  v_months_en constant text[] := array['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
                                       'October', 'November', 'December'];
  v_labels constant text[] := array['הצעת מחיר', 'חשבונית מס/קבלה', 'חשבונית מס', 'חשבונית זיכוי', 'חשבונית עסקה', 'קבלה',
                                    'יתרת פתיחה', 'מסמך'];
  v_labels_en constant text[] := array['Quote', 'Tax invoice/receipt', 'Tax invoice', 'Credit invoice', 'Proforma invoice',
                                       'Receipt', 'Opening balance', 'Document'];
  i integer;
begin
  -- dates, as app.sms_hebrew_date writes them: "יום ראשון, 15 בנובמבר" or "15 בנובמבר 2026"
  foreach v_key in array array['תאריך', 'תוקף', 'מועד תשלום'] loop
    continue when jsonb_typeof(v_values -> v_key) is distinct from 'string';
    v_text := v_values ->> v_key;
    v_match := regexp_match(v_text, '^(?:יום ([^ ,]+), )?([0-9]{1,2}) ב([^ ]+)(?: ([0-9]{4}))?$');
    continue when v_match is null or array_position(v_months, v_match[3]) is null
      or (v_match[1] is not null and array_position(v_weekdays, v_match[1]) is null);
    v_values := v_values || jsonb_build_object(v_key,
      case when v_match[1] is not null then v_weekdays_en[array_position(v_weekdays, v_match[1])] || ', ' else '' end
      || v_match[2] || ' ' || v_months_en[array_position(v_months, v_match[3])]
      || coalesce(' ' || v_match[4], ''));
  end loop;
  -- punch card entries, as app.punch_card_entries_text writes them
  if jsonb_typeof(v_values -> 'כניסות') = 'string' then
    v_text := v_values ->> 'כניסות';
    v_match := regexp_match(v_text, '^נשארו ([0-9]+) כניסות$');
    v_values := v_values || jsonb_build_object('כניסות',
      case when v_text = 'לא נשארו כניסות' then 'no entries left'
           when v_text = 'נשארה כניסה אחת' then '1 entry left'
           when v_match is not null then v_match[1] || ' entries left'
           else v_text end);
  end if;
  -- a document's name: its type's label (app.document_type_label, or "הצעת מחיר") and its number
  if jsonb_typeof(v_values -> 'מסמך') = 'string' then
    v_text := v_values ->> 'מסמך';
    for i in 1 .. array_length(v_labels, 1) loop
      if v_text = v_labels[i] or left(v_text, char_length(v_labels[i]) + 1) = v_labels[i] || ' ' then
        v_values := v_values || jsonb_build_object('מסמך', v_labels_en[i] || substr(v_text, char_length(v_labels[i]) + 1));
        exit;
      end if;
    end loop;
  end if;
  return v_values;
end;
$$;
revoke all on function app.message_values_english(jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The marketing envelope in English (= marketingEnvelope() with locale 'en'; DRAFT wording). The prefix keeps the word the
-- law requires: "פרסומת | Advertisement: " (review 1, until the owner answers question 668). Only a text that already
-- starts with "פרסומת" counts as marked; one that starts with "advertisement" (any letter case) gets "פרסומת | " in front,
-- never a second "Advertisement" (delta review 1). The leading space removed is JavaScript's trimStart() (NBSP, U+FEFF and
-- the other Unicode spaces included; app.english_trim_start), on the English functions only. The sender line is the same
-- merge fields; the unsubscribe line is not added when the text already holds {קישור הסרה}. The Hebrew functions are
-- unchanged.
-- ----------------------------------------------------------------------------
create or replace function app.english_trim_start(p_text text) returns text
language sql immutable
set search_path = ''
as $$
  -- = String.prototype.trimStart(): ASCII tab, LF, VT, FF, CR, space, and U+00A0, U+1680, U+2000-U+200A, U+2028, U+2029,
  -- U+202F, U+205F, U+3000, U+FEFF
  select regexp_replace(coalesce(p_text, ''),
           '^[' || chr(9) || chr(10) || chr(11) || chr(12) || chr(13) || chr(32) || chr(160) || chr(5760)
                || chr(8192) || '-' || chr(8202) || chr(8232) || chr(8233) || chr(8239) || chr(8287) || chr(12288)
                || chr(65279) || ']+', '')
$$;
revoke all on function app.english_trim_start(text) from public, anon, authenticated, service_role;

-- The English prefix: a text that starts with "פרסומת" is kept as it is; one that starts with "advertisement" (any letter
-- case) gets "פרסומת | " in front; anything else gets "פרסומת | Advertisement: "
create or replace function app.marketing_prefix_en(p_text text) returns text
language sql immutable
set search_path = ''
as $$
  select case when left(x.t, char_length('פרסומת')) = 'פרסומת' then coalesce(p_text, '')
              when lower(left(x.t, char_length('advertisement')) collate "C") = 'advertisement' then 'פרסומת | ' || x.t
              else 'פרסומת | Advertisement: ' || x.t end
    from (select app.english_trim_start(p_text) as t) x
$$;
revoke all on function app.marketing_prefix_en(text) from public, anon, authenticated, service_role;

create or replace function app.email_marketing_subject_en(p_subject text) returns text
language sql immutable
set search_path = ''
as $$
  select app.marketing_prefix_en(p_subject)
$$;
revoke all on function app.email_marketing_subject_en(text) from public, anon, authenticated, service_role;

create or replace function app.email_marketing_body_en(p_body text) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_sender constant text := '{שם העסק} · {טלפון העסק} · {כתובת העסק}';
  v_unsubscribe constant text := '{קישור הסרה}';
  v_body text := coalesce(p_body, '');
  v_tail text[] := '{}';
begin
  if not exists (select 1 from regexp_split_to_table(v_body, E'\n') line where btrim(line, E' \t\r') = v_sender) then
    v_tail := v_tail || v_sender;
  end if;
  if strpos(v_body, v_unsubscribe) = 0 then
    v_tail := v_tail || ('To unsubscribe: ' || v_unsubscribe);
  end if;
  if cardinality(v_tail) > 0 then
    v_body := regexp_replace(v_body, '[[:space:]]+$', '') || E'\n\n' || array_to_string(v_tail, E'\n');
  end if;
  return v_body;
end;
$$;
revoke all on function app.email_marketing_body_en(text) from public, anon, authenticated, service_role;

create or replace function app.sms_marketing_envelope_en(p_body text) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_sender constant text := '{שם העסק} · {טלפון העסק} · {כתובת העסק}';
  v_unsubscribe constant text := '{קישור הסרה}';
  v_body text;
  v_tail text[] := '{}';
begin
  v_body := app.marketing_prefix_en(p_body);
  if not exists (select 1 from regexp_split_to_table(v_body, E'\n') line where btrim(line, E' \t\r') = v_sender) then
    v_tail := v_tail || v_sender;
  end if;
  if strpos(v_body, v_unsubscribe) = 0 then
    v_tail := v_tail || ('To unsubscribe: ' || v_unsubscribe);
  end if;
  if cardinality(v_tail) > 0 then
    v_body := regexp_replace(v_body, '[[:space:]]+$', '') || E'\n\n' || array_to_string(v_tail, E'\n');
  end if;
  return v_body;
end;
$$;
revoke all on function app.sms_marketing_envelope_en(text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The English DRAFT texts, one per notice_kind and channel the Hebrew seeds have (the same merge fields each kind allows;
-- the values the system writes in words are put in English by app.message_values_english)
-- ----------------------------------------------------------------------------
create or replace function app.english_notice_texts()
returns table (n integer, notice_kind text, channel text, message_type text, name text, subject text, body text)
language sql immutable
set search_path = ''
as $$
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
        'Hello {שם פרטי}, we received your inquiry to {שם העסק}. We will get back to you on the next working day by {שעה}. {שם העסק}, {טלפון העסק}')
  ) as d(n, notice_kind, channel, message_type, name, subject, body)
$$;
revoke all on function app.english_notice_texts() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- What was seeded once (or held when first looked at): a deleted English template is never brought back
-- ----------------------------------------------------------------------------
create table if not exists app.english_template_seeds (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  notice_kind text not null,
  channel text not null,
  seeded_at timestamptz not null default now(),
  primary key (organization_id, notice_kind, channel)
);
alter table app.english_template_seeds enable row level security;
revoke all on table app.english_template_seeds from public, anon, authenticated, service_role;

-- p_kind / p_channel narrow the seed to one counterpart (null = every one); p_english_customer = the caller knows the
-- business has a customer who prefers English (the trigger on that customer's row)
create or replace function app.seed_english_notice_templates(p_org uuid, p_kind text default null, p_channel text default null,
                                                             p_english_customer boolean default false)
returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_added integer := 0;
  -- review 2: every path leaves 10 places for the Hebrew seeders and the owner
  v_room constant integer := 40;
begin
  -- review 5: only a business that exists and can write
  if p_org is null or not coalesce(app.org_writable(p_org), false) then
    return 0;
  end if;
  -- delta review 3: a business already at the room returns at once
  if (select count(*) from public.message_templates t where t.organization_id = p_org) >= v_room then
    return 0;
  end if;
  -- review 4: nothing left to seed (each counterpart seeded once, or an English one held) = return before anything else
  if not exists (select 1 from app.english_notice_texts() e
                  where (p_kind is null or e.notice_kind = p_kind) and (p_channel is null or e.channel = p_channel)
                    and exists (select 1 from public.message_templates t
                                 where t.organization_id = p_org and t.notice_kind = e.notice_kind and t.channel = e.channel
                                   and t.locale <> 'en')
                    and not exists (select 1 from app.english_template_seeds s
                                     where s.organization_id = p_org and s.notice_kind = e.notice_kind and s.channel = e.channel)
                    and not exists (select 1 from public.message_templates t
                                     where t.organization_id = p_org and t.notice_kind = e.notice_kind and t.channel = e.channel
                                       and t.locale = 'en')) then
    return 0;
  end if;
  -- only a business with a live lead or contact who prefers English
  if not p_english_customer
     and not exists (select 1 from public.contacts c
                      where c.organization_id = p_org and c.preferred_locale = 'en' and c.deleted_at is null)
     and not exists (select 1 from public.leads l
                      where l.organization_id = p_org and l.preferred_locale = 'en' and l.deleted_at is null) then
    return 0;
  end if;
  -- an English marked template the business already holds counts as seeded
  insert into app.english_template_seeds (organization_id, notice_kind, channel)
  select distinct p_org, t.notice_kind, t.channel from public.message_templates t
   where t.organization_id = p_org and t.notice_kind is not null and t.locale = 'en'
  on conflict do nothing;
  for v_row in
    select e.* from app.english_notice_texts() e
     where (p_kind is null or e.notice_kind = p_kind) and (p_channel is null or e.channel = p_channel)
       -- the counterpart of a Hebrew marked template the business holds
       and exists (select 1 from public.message_templates t
                    where t.organization_id = p_org and t.notice_kind = e.notice_kind and t.channel = e.channel and t.locale <> 'en')
       and not exists (select 1 from app.english_template_seeds s
                        where s.organization_id = p_org and s.notice_kind = e.notice_kind and s.channel = e.channel)
     order by e.n
  loop
    -- review 4: the cheap checks first, without the lock
    exit when (select count(*) from public.message_templates t where t.organization_id = p_org) >= v_room;
    -- a template of the business already holds the name: skipped until the next try
    continue when exists (select 1 from public.message_templates t where t.organization_id = p_org and lower(t.name) = lower(v_row.name));
    -- the cap's own lock (app.message_templates_cap), only right before an insert; the count judged again under it
    perform pg_advisory_xact_lock(hashtextextended('message_templates:' || p_org::text, 0));
    exit when (select count(*) from public.message_templates t where t.organization_id = p_org) >= v_room;
    -- delta review 2: judged again under the lock (another writer may have taken the name or seeded it meanwhile)
    continue when exists (select 1 from public.message_templates t where t.organization_id = p_org and lower(t.name) = lower(v_row.name));
    continue when exists (select 1 from app.english_template_seeds s
                           where s.organization_id = p_org and s.notice_kind = v_row.notice_kind and s.channel = v_row.channel);
    begin
      insert into public.message_templates (organization_id, name, channel, message_type, subject, body, locale, notice_kind,
                                            wording_version)
      values (p_org, v_row.name, v_row.channel, v_row.message_type, v_row.subject, v_row.body, 'en', v_row.notice_kind,
              'en-draft-1');
      insert into app.english_template_seeds (organization_id, notice_kind, channel)
      values (p_org, v_row.notice_kind, v_row.channel)
      on conflict do nothing;
      v_added := v_added + 1;
    exception when others then
      raise warning 'English template % not seeded for business % (SQLSTATE %)', v_row.n, p_org, sqlstate;
    end;
  end loop;
  return v_added;
end;
$$;
revoke all on function app.seed_english_notice_templates(uuid, text, text, boolean) from public, anon, authenticated, service_role;

-- A Hebrew marked template was added (a seed): its English counterpart
create or replace function app.message_templates_seed_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  begin
    perform app.seed_english_notice_templates(new.organization_id, new.notice_kind, new.channel);
  exception when others then
    raise warning 'English templates not seeded for business % (SQLSTATE %)', new.organization_id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.message_templates_seed_english() from public, anon, authenticated, service_role;

-- A lead or contact was saved preferring English: every counterpart the business lacks
create or replace function app.customers_seed_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  begin
    perform app.seed_english_notice_templates(new.organization_id, null, null, true);
  exception when others then
    raise warning 'English templates not seeded for business % (SQLSTATE %)', new.organization_id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.customers_seed_english() from public, anon, authenticated, service_role;

create or replace trigger message_templates_zz_seed_english after insert on public.message_templates
  for each row when (new.notice_kind is not null and new.locale <> 'en')
  execute function app.message_templates_seed_english();
create or replace trigger contacts_zz_seed_english after insert or update of preferred_locale on public.contacts
  for each row when (new.preferred_locale = 'en' and new.deleted_at is null)
  execute function app.customers_seed_english();
create or replace trigger leads_zz_seed_english after insert or update of preferred_locale on public.leads
  for each row when (new.preferred_locale = 'en' and new.deleted_at is null)
  execute function app.customers_seed_english();

-- ----------------------------------------------------------------------------
-- Review 3: a person cannot change the language of a template the system chooses (notice_kind set); the server's own
-- writes are not judged. Invoker: current_user tells a person's write from the server's.
-- ----------------------------------------------------------------------------
create or replace function app.message_templates_notice_locale() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  -- outsider guard: a write the caller may not make is RLS's to refuse
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if current_user = 'authenticated' and old.notice_kind is not null and new.locale is distinct from old.locale then
    raise exception 'a template the system chooses keeps its language' using errcode = 'P0001',
      hint = 'message_template:notice_locale';
  end if;
  return new;
end;
$$;
revoke all on function app.message_templates_notice_locale() from public, anon;
grant execute on function app.message_templates_notice_locale() to authenticated;
create or replace trigger message_templates_notice_locale before update of locale on public.message_templates
  for each row execute function app.message_templates_notice_locale();

-- ----------------------------------------------------------------------------
-- DOC-15's document link: the template in the customer's language; the old two-argument form is the Hebrew choice
-- ----------------------------------------------------------------------------
create or replace function app.document_message_template_for(p_org uuid, p_channel text, p_contact uuid) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_locale text := app.customer_locale(p_org, p_contact);
begin
  perform app.seed_document_link_templates(p_org);
  select t.id into v_id from public.message_templates t
   where t.organization_id = p_org and t.notice_kind = 'document_link' and t.channel = p_channel
     and t.message_type = 'requested_document' and t.is_active
     -- HEB-07: an English template only for a customer who prefers English, and first for them
     and app.template_locale_ok(t.locale, v_locale)
   order by (t.locale = 'en') desc, t.created_at, t.id
   limit 1;
  if v_id is null or app.message_template_sendable(p_org, v_id) is not null then
    return null;
  end if;
  return v_id;
end;
$$;
revoke all on function app.document_message_template_for(uuid, text, uuid) from public, anon, authenticated, service_role;

create or replace function app.document_message_template(p_org uuid, p_channel text) returns uuid
language sql volatile security definer
set search_path = ''
as $$
  select app.document_message_template_for(p_org, p_channel, null)
$$;
revoke all on function app.document_message_template(uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The choosers and the composers (bodies as built before this file, each with only the HEB-07 lines)
-- ----------------------------------------------------------------------------
-- the body as built before this file (pg_get_functiondef); HEB-07: the language of the person the message goes to
CREATE OR REPLACE FUNCTION app.meeting_customer_template(p_org uuid, p_contact uuid, p_lead uuid, p_notice text)
 RETURNS TABLE(template_id uuid, channel text, contact_id uuid, lead_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with customer as (
    select c.id as contact_id, null::uuid as lead_id, c.preferred_channel, c.phone_e164, c.email, c.preferred_locale
      from public.contacts c
     where p_contact is not null and c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
    union all
    select null::uuid, l.id, l.preferred_channel, l.phone_e164, l.email, l.preferred_locale
      from public.leads l
     where p_lead is not null and l.organization_id = p_org and l.id = p_lead and l.deleted_at is null
       and not exists (select 1 from public.contacts c
                        where p_contact is not null and c.organization_id = p_org and c.id = p_contact and c.deleted_at is null)
  )
  select t.id, t.channel, cu.contact_id, cu.lead_id
    from customer cu
    cross join lateral (
      select ch, ord from (values (cu.preferred_channel, 0), ('sms', 1), ('email', 2)) v(ch, ord)
       where ch in ('sms', 'email')
    ) o
    join public.message_templates t
      on t.organization_id = p_org and t.channel = o.ch and t.is_active
     and t.message_type = 'meeting_reminder' and t.notice_kind = p_notice
     -- HEB-07: an English template only for a customer who prefers English, and first for them
     and app.template_locale_ok(t.locale, cu.preferred_locale)
   where nullif(btrim(case when o.ch = 'email' then cu.email else cu.phone_e164 end), '') is not null
     -- SMS-06 follow-up (item 3): SMS only while the business's SMS channel is open (a balance loaded, not cleared)
     and (o.ch <> 'sms' or app.sms_channel_open(p_org))
   order by o.ord, (t.locale = 'en') desc, t.created_at, t.id
   limit 1
$function$;

-- the body as built before this file (pg_get_functiondef); HEB-07: the customer's language
CREATE OR REPLACE FUNCTION app.punch_card_notice_template(p_org uuid, p_contact uuid, p_kind text)
 RETURNS TABLE(template_id uuid, channel text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select t.id, t.channel
    from public.contacts c
    cross join lateral (
      select ch, ord from (values (c.preferred_channel, 0), ('sms', 1), ('whatsapp', 2), ('email', 3)) v(ch, ord)
       where ch in ('sms', 'whatsapp', 'email')
    ) o
    join public.message_templates t
      on t.organization_id = c.organization_id and t.channel = o.ch and t.is_active
     and t.message_type = 'punch_card_notice' and t.notice_kind = 'punch_card_' || p_kind
     -- HEB-07: an English template only for a customer who prefers English, and first for them
     and app.template_locale_ok(t.locale, c.preferred_locale)
   where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
     and nullif(btrim(case when o.ch = 'email' then c.email else c.phone_e164 end), '') is not null
     -- SMS-06 follow-up (item 3): SMS only while the business's SMS channel is open (a balance loaded, not cleared)
     and (o.ch <> 'sms' or app.sms_channel_open(p_org))
   order by o.ord, (t.locale = 'en') desc, t.created_at, t.id
   limit 1
$function$;

-- the body as built before this file (pg_get_functiondef); HEB-07: the customer's language
CREATE OR REPLACE FUNCTION app.signature_customer_template(p_org uuid, p_contact uuid, p_lead uuid)
 RETURNS TABLE(template_id uuid, channel text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with customer as (
    select c.preferred_channel, c.phone_e164, c.email, c.preferred_locale
      from public.contacts c
     where p_contact is not null and c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
    union all
    select l.preferred_channel, l.phone_e164, l.email, l.preferred_locale
      from public.leads l
     where p_contact is null and p_lead is not null and l.organization_id = p_org and l.id = p_lead and l.deleted_at is null
  )
  select t.id, t.channel
    from customer cu
    cross join lateral (
      select ch, ord from (values (cu.preferred_channel, 0), ('sms', 1), ('email', 2)) v(ch, ord)
       where ch in ('sms', 'email')
    ) o
    join public.message_templates t
      on t.organization_id = p_org and t.channel = o.ch and t.is_active
     and t.message_type = 'requested_document' and t.notice_kind = 'signature_reminder'
     -- HEB-07: an English template only for a customer who prefers English, and first for them
     and app.template_locale_ok(t.locale, cu.preferred_locale)
   where nullif(btrim(case when o.ch = 'email' then cu.email else cu.phone_e164 end), '') is not null
     -- SMS-06 follow-up (item 3): SMS only while the business's SMS channel is open (a balance loaded, not cleared)
     and (o.ch <> 'sms' or app.sms_channel_open(p_org))
   order by o.ord, (t.locale = 'en') desc, t.created_at, t.id
   limit 1
$function$;

-- the body as built before this file (pg_get_functiondef); HEB-07: the customer's language
CREATE OR REPLACE FUNCTION app.quote_reminder_template(p_quote quotes, p_contact uuid)
 RETURNS TABLE(template_id uuid, channel text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with last_sent as (
    select j.payload ->> 'channel' as ch
      from app.jobs j
     where j.organization_id = p_quote.organization_id and j.kind = 'message.send'
       and j.payload ->> 'quote_id' = p_quote.id::text
       and (j.payload ? 'reply_to_user_id' or j.payload ? 'sent_by_user_id')
     order by j.created_at desc, j.id desc
     limit 1
  ), customer as (
    select c.email, c.phone_e164, c.preferred_locale from public.contacts c
     where c.organization_id = p_quote.organization_id and c.id = p_contact and c.deleted_at is null
  )
  select t.id, t.channel
    from customer cu
    cross join lateral (
      select ch, ord from (values ((select ch from last_sent), 0), ('email', 1), ('sms', 2)) v(ch, ord) where ch in ('email', 'sms')
    ) o
    join public.message_templates t
      on t.organization_id = p_quote.organization_id and t.channel = o.ch and t.is_active
     and t.message_type = 'requested_document' and t.notice_kind = 'quote_reminder'
     -- HEB-07: an English template only for a customer who prefers English, and first for them
     and app.template_locale_ok(t.locale, cu.preferred_locale)
   where case when o.ch = 'email' then btrim(coalesce(cu.email, '')) ~ '^[^@[:space:]]+@[^@[:space:]]+$'
              else nullif(btrim(coalesce(cu.phone_e164, '')), '') is not null
                   and app.sms_channel_open(p_quote.organization_id) end
   order by o.ord, (t.locale = 'en') desc, t.created_at, t.id
   limit 1
$function$;

-- the body as built before this file (pg_get_functiondef); HEB-07: the template in the customer's language (app.document_message_template_for), one line
CREATE OR REPLACE FUNCTION app.document_message_enqueue(p_org uuid, p_document uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := auth.uid();
  v_doc public.accounting_documents;
  v_contact uuid;
  v_owner uuid;
  v_team uuid;
  v_email text;
  v_template uuid;
  v_found integer;
  v_job uuid;
begin
  if v_user is null or p_org is null or p_document is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- a member who may write (never a viewer or a support session) in a writable business
  if not app.can_write(p_org) then
    raise exception 'not permitted' using errcode = '42501', hint = 'document_message:not_permitted';
  end if;
  -- the rights of the document's link, for a document the caller reads (42501 otherwise)
  v_doc := app.document_link_check(p_org, p_document);
  if not coalesce(app.org_has_feature(p_org, 'documents'), false) then
    raise exception 'documents are not in this plan' using errcode = 'P0001', hint = 'feature:documents';
  end if;
  if not (v_doc.doc_type = any (app.document_link_types())) then
    raise exception 'this document type has no customer link' using errcode = 'P0001', hint = 'document_link:type';
  end if;
  if v_doc.status <> 'active' then
    raise exception 'the document is cancelled' using errcode = 'P0001', hint = 'document_link:cancelled';
  end if;
  if not app.document_link_record_live(v_doc) then
    raise exception 'the document''s record is not live' using errcode = 'P0001', hint = 'document_link:deleted';
  end if;
  if not coalesce(app.org_public_pages_open(p_org), false) then
    raise exception 'the customer link cannot open now' using errcode = 'P0001', hint = 'document_message:link_closed';
  end if;
  -- the business chose the invoicing provider to email its documents: our system sends none
  if app.document_delivery_of(p_org) <> 'system' then
    raise exception 'the provider emails the documents' using errcode = 'P0001', hint = 'document_message:provider_delivery';
  end if;

  -- the customer, live and readable by the sender, with a plain email
  v_contact := app.document_message_customer(v_doc);
  if v_contact is not null then
    select c.owner_id, c.team_id, c.email into v_owner, v_team, v_email
      from public.contacts c where c.organization_id = p_org and c.id = v_contact;
  end if;
  if v_contact is null or not app.record_email_readable(p_org, 'contact', v_contact, v_owner, v_team) then
    raise exception 'the document has no customer to send to' using errcode = 'P0001', hint = 'document_message:no_contact';
  end if;
  if not coalesce(app.email_address_ok(nullif(btrim(coalesce(v_email, '')), '')), false) then
    raise exception 'the customer has no email' using errcode = 'P0001', hint = 'record_email:no_address';
  end if;

  -- the card's cap: 30 a person an hour across every business, counted under a lock of the person; the person's lock is
  -- taken before the template seed's lock (every send path takes record_email:<user> first)
  perform pg_advisory_xact_lock(hashtextextended('record_email:' || v_user::text, 0));
  v_found := app.automation_email_sent_last_hour(v_user);
  if v_found >= app.record_email_hourly_limit() then
    raise exception 'too many emails this hour' using errcode = 'P0001', hint = 'record_email:rate';
  end if;

  v_template := app.document_message_template_for(p_org, 'email', v_contact);
  if v_template is null then
    if app.document_template_list_full(p_org, 'email') then
      raise exception 'the template list is full' using errcode = 'P0001', hint = 'document_message:templates_full';
    end if;
    raise exception 'no email template for documents' using errcode = 'P0001', hint = 'document_message:no_template';
  end if;

  v_job := app.enqueue_job(p_org, 'message.send',
                           jsonb_build_object('channel', 'email', 'message_type', 'requested_document', 'template_id', v_template,
                                              'document_id', v_doc.id, 'contact_id', v_contact, 'reply_to_user_id', v_user),
                           null);
  return jsonb_build_object('job_id', v_job, 'paused', coalesce(app.customer_sending_paused(p_org), false));
end;
$function$;

-- the body as built before this file (pg_get_functiondef); HEB-07: the template in the customer's language (app.document_message_template_for), one line
CREATE OR REPLACE FUNCTION app.document_message_auto(p_doc accounting_documents, p_req app.invoice_issue_requests)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_contact uuid;
  v_email text;
  v_phone text;
  v_channel text;
  v_template uuid;
  v_outcome text;
  v_notice text;
  v_job uuid;
begin
  if p_doc.id is null or p_doc.provider is null or p_doc.provider_document_id is null or p_doc.status <> 'active'
     or not (p_doc.doc_type = any (app.document_link_types())) then
    return null;
  end if;
  -- one decision per request: the provider emails what it was asked to (send_email true); ours sends nothing then, whatever
  -- document_delivery says now
  if not app.document_request_ours(p_req) then
    return null;
  end if;
  insert into app.document_messages (organization_id, document_id, request_id, outcome)
  values (p_doc.organization_id, p_doc.id, p_req.id, 'closed')
  on conflict (organization_id, document_id) do nothing;
  if not found then
    return null;
  end if;
  v_contact := app.document_message_customer(p_doc);
  if v_contact is not null then
    select nullif(btrim(coalesce(c.email, '')), ''), c.phone_e164 into v_email, v_phone
      from public.contacts c where c.organization_id = p_doc.organization_id and c.id = v_contact;
  end if;
  -- owner (453) ב: by email; with no email, by SMS (a service message, so SMS-06's balance and consent_service_blocked apply
  -- in the queue and the composer); with neither, nothing is sent and the document reads "לא נשלח ללקוח"
  v_channel := case when coalesce(app.email_address_ok(v_email), false) then 'email'
                    when v_phone is not null then 'sms' end;
  if not coalesce(app.org_writable(p_doc.organization_id), false)
     or not coalesce(app.org_has_feature(p_doc.organization_id, 'documents'), false)
     or not coalesce(app.org_public_pages_open(p_doc.organization_id), false)
     or not app.document_link_record_live(p_doc) then
    v_outcome := 'closed';
  elsif v_contact is null then
    v_outcome := 'no_customer';
  elsif v_channel is null then
    v_outcome := 'no_address';
  elsif v_channel = 'sms' and not coalesce(app.collection_sms_room(p_doc.organization_id), false) then
    v_outcome := 'no_sms';
  else
    v_template := app.document_message_template_for(p_doc.organization_id, v_channel, v_contact);
    if v_template is null then
      v_outcome := 'no_template';
      if app.document_template_list_full(p_doc.organization_id, v_channel) then
        v_notice := 'templates_full';
      end if;
    else
      v_job := app.enqueue_job(p_doc.organization_id, 'message.send',
                               jsonb_build_object('channel', v_channel, 'message_type', 'requested_document',
                                                  'template_id', v_template, 'document_id', p_doc.id, 'contact_id', v_contact),
                               null);
      v_outcome := 'queued';
    end if;
  end if;
  update app.document_messages m set outcome = v_outcome, job_id = v_job, channel = v_channel
   where m.organization_id = p_doc.organization_id and m.document_id = p_doc.id;
  if v_outcome <> 'queued' then
    perform app.document_message_notice(p_doc, p_req, coalesce(v_notice, v_outcome));
  end if;
  return v_outcome;
end;
$function$;

-- the body as built before this file (pg_get_functiondef); HEB-07: the customer's language
CREATE OR REPLACE FUNCTION app.collection_customer_message(p_org uuid, p_document uuid, p_deal uuid, p_contact uuid, p_due date, p_offset integer, p_reminder_day date, p_zone text)
 RETURNS TABLE(o_outcome text, o_job uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_on boolean;
  v_contact uuid;
  v_phone text;
  v_email text;
  v_sms boolean;
  v_template uuid;
  v_channel text;
  v_problem text;
  v_stages smallint[];
  v_preferred text;
  v_try text;
  v_blocked boolean := false;
  v_next integer;
  v_until date;
  v_event timestamptz;
  v_old record;
begin
  select s.collection_customer_reminder, s.collection_customer_stages into v_on, v_stages
    from public.org_document_settings s where s.organization_id = p_org;
  if not coalesce(v_on, false) then
    return;
  end if;
  -- owner (256) ג: only the stages the business chose
  if not (p_offset = any (coalesce(v_stages, '{}'::smallint[]))) then
    o_outcome := 'stage_off';
    return next;
    return;
  end if;
  begin
    -- the person the debt is owed by: the document's contact, else its deal's contact; live only
    if p_contact is not null then
      select c.id, nullif(btrim(c.phone_e164), ''), nullif(btrim(c.email), ''), c.preferred_channel
        into v_contact, v_phone, v_email, v_preferred
        from public.contacts c
       where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null;
    elsif p_deal is not null then
      select c.id, nullif(btrim(c.phone_e164), ''), nullif(btrim(c.email), ''), c.preferred_channel
        into v_contact, v_phone, v_email, v_preferred
        from public.deals dl
        join public.contacts c on c.organization_id = dl.organization_id and c.id = dl.contact_id and c.deleted_at is null
       where dl.organization_id = p_org and dl.id = p_deal and dl.deleted_at is null;
    end if;
    if v_contact is null then
      o_outcome := 'no_customer';
      return next;
      return;
    end if;
    -- third review 1 (a): SMS only while the plan's flag is on and the month's quota has room
    v_sms := app.collection_sms_room(p_org);
    if not ((v_sms and v_phone is not null) or v_email is not null) then
      -- a phone the plan's SMS (off or used up this month) cannot reach: 'quota'; no usable address at all: 'no_address'
      o_outcome := case when v_phone is not null and coalesce(app.org_has_feature(p_org, 'sms'), false) then 'quota'
                        else 'no_address' end;
      return next;
      return;
    end if;
    -- second review 1
    if app.customer_sending_paused(p_org) then
      o_outcome := 'paused';
      return next;
      return;
    end if;
    if not app.collection_message_worker_seen() then
      o_outcome := 'no_provider';
      return next;
      return;
    end if;

    perform app.seed_collection_reminder_templates(p_org);
    -- owner (257) ד: the contact's preferred channel (CON-10) when it is SMS or email and its address exists (SMS also needs
    -- the plan's `sms`), else SMS (with `sms` and a phone), else email; the first of them with an active template
    foreach v_try in array array[case when v_preferred in ('sms', 'email') then v_preferred end, 'sms', 'email'] loop
      continue when v_try is null or v_template is not null;
      continue when v_try = 'sms' and not (v_sms and v_phone is not null);
      continue when v_try = 'email' and v_email is null;
      continue when not exists (select 1 from public.message_templates t
                                 where t.organization_id = p_org and t.channel = v_try and t.is_active
                                   and t.message_type = 'collection' and t.notice_kind = 'collection_reminder'
                                   -- HEB-07: the customer's language
                                   and app.template_locale_ok(t.locale, app.customer_locale(p_org, v_contact)));
      -- second review 1: a service-blocked address (or one that cannot be checked) is not sent to on this channel
      if coalesce(app.consent_service_blocked(p_org, v_try, case when v_try = 'email' then v_email else v_phone end), true) then
        v_blocked := true;
        continue;
      end if;
      select t.id, t.channel into v_template, v_channel
        from public.message_templates t
       where t.organization_id = p_org and t.channel = v_try and t.is_active
         and t.message_type = 'collection' and t.notice_kind = 'collection_reminder'
         -- HEB-07: an English template only for a customer who prefers English, and first for them
         and app.template_locale_ok(t.locale, app.customer_locale(p_org, v_contact))
       order by (t.locale = 'en') desc, t.created_at, t.id
       limit 1;
    end loop;
    if v_template is null then
      o_outcome := case when v_blocked then 'blocked' else 'no_template' end;
      return next;
      return;
    end if;
    v_problem := app.message_template_sendable(p_org, v_template);
    if v_problem is not null then
      perform app.message_send_refused(p_org, v_template, v_problem);
      o_outcome := 'template:' || left(regexp_replace(v_problem, '[^a-z_]', '_', 'g'), 40);
      return next;
      return;
    end if;

    -- review 1: valid until the next stage's day begins (the last stage: 7 days from its own day)
    select min(k) into v_next from unnest(app.collection_reminder_offsets()) k where k > p_offset;
    if v_next is null then
      v_until := p_reminder_day + 7;
    else
      v_until := app.add_business_days(p_org, p_due + v_next, 0);
    end if;
    v_event := v_until::timestamp at time zone p_zone;

    -- review 1: the document's earlier messages still waiting are superseded by this one
    for v_old in
      select r.customer_job_id from app.collection_reminders_sent r
       where r.organization_id = p_org and r.document_id = p_document and r.customer_outcome = 'queued'
         and r.customer_job_id is not null
    loop
      perform app.collection_customer_cancel(p_org, v_old.customer_job_id, 'superseded', 'superseded');
    end loop;

    -- see the header: the future sender re-reads the document by collection_document_id and fills the amount at send time
    o_job := app.enqueue_job(
      p_org, 'message.send',
      jsonb_build_object('channel', v_channel, 'message_type', 'collection', 'template_id', v_template,
                         'contact_id', v_contact, 'collection_document_id', p_document,
                         'event_at', to_char(v_event at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
    o_outcome := 'queued';
    return next;
  exception when others then
    raise warning 'crm-collection-reminders: customer message of document % failed (SQLSTATE %)', p_document, sqlstate;
    o_outcome := 'failed';
    o_job := null;
    return next;
  end;
end;
$function$;

-- the body as built before this file (pg_get_functiondef); HEB-07: the customer's language (the contact, else the lead the request goes to)
CREATE OR REPLACE FUNCTION app.review_request_person(p_org uuid, p_kind text, p_source uuid, p_lead uuid, p_contact uuid, p_due date, p_zone text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_id uuid;
  v_lead uuid;
  v_contact uuid;
  v_phone text;
  v_email text;
  v_preferred text;
  v_sms boolean;
  v_try text;
  v_address text;
  v_template uuid;
  v_tpl uuid;
  v_no_consent boolean := false;
  v_channel text;
  v_problem text;
  v_last_problem text;
  v_found_template boolean := false;
  v_found_address boolean := false;
  v_job uuid;
  v_outcome text;
  v_target uuid := p_contact;
  v_converted_at timestamptz;
  v_converted_contact uuid;
  v_hash text;
begin
  insert into app.review_requests (organization_id, source_kind, source_id, contact_id)
  values (p_org, p_kind, p_source, null)
  on conflict (organization_id, source_kind, source_id) do nothing
  returning id into v_id;
  if v_id is null then
    -- judged already (by an earlier run or a run beside this one)
    return null;
  end if;
  begin
    if v_target is null and p_lead is not null then
      -- (309) ב: a live lead that is not converted; review (3): one converted meanwhile asks its contact instead
      select l.converted_at, l.converted_contact_id into v_converted_at, v_converted_contact
        from public.leads l
       where l.organization_id = p_org and l.id = p_lead and l.deleted_at is null;
      if found and v_converted_at is null then
        select l.id, nullif(btrim(l.phone_e164), ''), nullif(btrim(l.email), ''), l.preferred_channel
          into v_lead, v_phone, v_email, v_preferred
          from public.leads l
         where l.organization_id = p_org and l.id = p_lead;
      elsif found then
        v_target := v_converted_contact;
      end if;
    end if;
    if v_target is not null then
      select c.id, nullif(btrim(c.phone_e164), ''), nullif(btrim(c.email), ''), c.preferred_channel
        into v_contact, v_phone, v_email, v_preferred
        from public.contacts c
       where c.organization_id = p_org and c.id = v_target and c.deleted_at is null;
    end if;
    if v_contact is null and v_lead is null then
      update app.review_requests set outcome = 'no_contact' where id = v_id;
      return 'no_contact';
    end if;
    update app.review_requests set contact_id = v_contact, lead_id = v_lead where id = v_id;
    -- once per person per 90 days (a request queued, whatever became of it)
    if exists (select 1 from app.review_requests r
                where r.organization_id = p_org
                  and (r.contact_id = v_contact or r.lead_id = v_lead
                       -- review (3): a contact's 90 days also count rows still on a lead converted into it
                       or (v_contact is not null and r.lead_id in (select l.id from public.leads l
                                                                     where l.organization_id = p_org
                                                                       and l.converted_contact_id = v_contact)))
                  and r.outcome = 'queued'
                  and r.created_at > now() - make_interval(days => app.review_request_gap_days())) then
      update app.review_requests set outcome = 'recent' where id = v_id;
      return 'recent';
    end if;

    perform app.seed_review_request_templates(p_org);
    v_sms := app.collection_sms_room(p_org);
    foreach v_try in array case when v_preferred = 'email' then array['email', 'sms'] else array['sms', 'email'] end loop
      continue when v_template is not null;
      v_address := case when v_try = 'email' then v_email else v_phone end;
      continue when v_address is null or (v_try = 'sms' and not v_sms);
      v_found_address := true;
      select t.id into v_tpl
        from public.message_templates t
       where t.organization_id = p_org and t.channel = v_try and t.is_active
         and t.message_type = 'review_request' and t.notice_kind = 'review_request'
         -- HEB-07: an English template only for a customer who prefers English, and first for them
         and app.template_locale_ok(t.locale, app.customer_locale(p_org, v_contact, v_lead))
       order by (t.locale = 'en') desc, t.created_at, t.id
       limit 1;
      continue when v_tpl is null;
      v_found_template := true;
      v_problem := app.message_template_sendable(p_org, v_tpl);
      if v_problem is not null then
        v_last_problem := v_problem;
        perform app.message_send_refused(p_org, v_tpl, v_problem);
        continue;
      end if;
      -- the grant is read to choose the channel only; the queue's send check decides
      if coalesce(app.consent_granted(p_org, v_try, v_address), false)
         and not coalesce(app.consent_suppressed(p_org, v_try, v_address), true) then
        v_template := v_tpl;
        v_channel := v_try;
      else
        v_no_consent := true;
      end if;
    end loop;
    if v_template is null then
      v_outcome := case
        -- a phone the plan's SMS (on, but used up this month) cannot reach and no email: 'quota'
        when not v_found_address and v_phone is not null and v_email is null
             and coalesce(app.org_has_feature(p_org, 'sms'), false) then 'quota'
        when not v_found_address then 'no_address'
        when not v_found_template then 'no_template'
        when v_no_consent then 'no_consent'
        else 'template:' || left(regexp_replace(coalesce(v_last_problem, 'unknown'), '[^a-z_]', '_', 'g'), 40) end;
      update app.review_requests set outcome = v_outcome where id = v_id;
      return v_outcome;
    end if;

    -- review (2): once per address per 90 days too (the HMAC of the chosen channel's address; no key = not checked)
    if app.consent_key_present() then
      v_hash := app.consent_address_hash(p_org, case when v_channel = 'email' then 'email' else 'phone' end,
                                         case when v_channel = 'email' then v_email else v_phone end);
    end if;
    if v_hash is not null
       and exists (select 1 from app.review_requests r
                    where r.organization_id = p_org and r.address_hash = v_hash and r.outcome = 'queued'
                      and r.created_at > now() - make_interval(days => app.review_request_gap_days())) then
      update app.review_requests set outcome = 'recent' where id = v_id;
      return 'recent';
    end if;

    v_job := app.enqueue_job(
      p_org, 'message.send',
      jsonb_build_object('channel', v_channel, 'message_type', 'review_request', 'template_id', v_template,
                         'review_request_id', v_id,
                         -- valid until the end of the 7th day after the due day, in the business's zone
                         'event_at', to_char(((p_due + 8)::timestamp at time zone p_zone) at time zone 'UTC',
                                             'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
      || case when v_contact is not null then jsonb_build_object('contact_id', v_contact)
              else jsonb_build_object('lead_id', v_lead) end);
    update app.review_requests set outcome = 'queued', channel = v_channel, job_id = v_job, address_hash = v_hash where id = v_id;
    return 'queued';
  exception when others then
    raise warning 'crm-review-requests: % % of business % failed (SQLSTATE %)', p_kind, p_source, p_org, sqlstate;
    update app.review_requests set outcome = 'failed' where id = v_id;
    return 'failed';
  end;
end;
$function$;

-- the body as built before this file (pg_get_functiondef); HEB-07: the customer's language
CREATE OR REPLACE FUNCTION app.instant_reply_queue(p_org uuid, p_form uuid, p_lead uuid, p_contact uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_setting text := nullif(current_setting('app.instant_reply_submission', true), '');
  v_submission uuid;
  v_payload jsonb;
  v_typed_phone text;
  v_typed_email text;
  v_phone text;
  v_email text;
  v_deleted timestamptz;
  v_now timestamptz := now();
  v_kind text;
  v_deadline timestamptz;
  v_channels text[] := '{}';
  v_channel text;
  v_template uuid;
  v_problem text;
  v_outcome text;
  v_job uuid;
  v_inserted integer;
  v_take text;
begin
  perform set_config('app.instant_reply_submission', '', true);
  if v_setting is null or v_setting !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return null;
  end if;
  v_submission := v_setting::uuid;
  select s.payload into v_payload from public.form_submissions s
   where s.organization_id = p_org and s.id = v_submission and s.form_id = p_form and s.status <> 'spam';
  if not found then
    return null;
  end if;
  -- a web form with the switch on
  if not exists (select 1 from public.forms f
                  where f.organization_id = p_org and f.id = p_form and f.kind = 'form' and f.instant_reply) then
    return null;
  end if;
  -- once per submission
  insert into app.instant_replies (submission_id, organization_id, form_id, outcome)
  values (v_submission, p_org, p_form, 'judging')
  on conflict (submission_id) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    return null;
  end if;

  if not coalesce(app.org_has_feature(p_org, 'instant_reply'), false) then
    v_outcome := 'feature_off';
  elsif not coalesce(app.org_writable(p_org), false) then
    v_outcome := 'not_writable';
  elsif p_lead is null and p_contact is null then
    v_outcome := 'no_record';
  end if;

  if v_outcome is null then
    if p_lead is not null then
      select l.phone_e164, l.email, l.deleted_at into v_phone, v_email, v_deleted
        from public.leads l where l.organization_id = p_org and l.id = p_lead;
    else
      select c.phone_e164, c.email, c.deleted_at into v_phone, v_email, v_deleted
        from public.contacts c where c.organization_id = p_org and c.id = p_contact;
    end if;
    if not found or v_deleted is not null then
      v_outcome := 'no_record';
    end if;
  end if;

  if v_outcome is null then
    -- owner (80) א: only the address typed in this submission, and only while it is the record's own address
    v_typed_phone := app.normalize_phone(nullif(btrim(coalesce(v_payload ->> 'phone', '')), ''));
    v_typed_email := nullif(lower(btrim(coalesce(v_payload ->> 'email', ''))), '');
    if v_typed_email is not null and v_typed_email !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
      v_typed_email := null;
    end if;
    -- (b) SMS when the business has the sms key, else email
    if v_typed_phone is not null and v_phone is not null and v_typed_phone = v_phone
       and coalesce(app.org_has_feature(p_org, 'sms'), false) then
      v_channels := v_channels || 'sms'::text;
    end if;
    if v_typed_email is not null and v_email is not null and v_typed_email = lower(btrim(v_email)) then
      v_channels := v_channels || 'email'::text;
    end if;
    if cardinality(v_channels) = 0 then
      v_outcome := 'no_address';
    end if;
  end if;

  if v_outcome is null then
    -- (c) the return time: the business's response target counted in working time; the business is open now when no
    -- working time has to pass before now
    v_kind := case when app.response_deadline(p_org, v_now, 0) <= v_now then 'instant_reply_open' else 'instant_reply_closed' end;
    v_deadline := app.response_deadline(p_org, v_now, app.response_target_minutes(p_org));
    if v_deadline is null then
      v_outcome := 'no_deadline';
    end if;
  end if;

  if v_outcome is null then
    perform app.seed_instant_reply_templates(p_org);
    foreach v_channel in array v_channels loop
      select t.id into v_template from public.message_templates t
       where t.organization_id = p_org and t.channel = v_channel and t.is_active
         and t.message_type = 'instant_reply' and t.notice_kind = v_kind
         -- HEB-07: an English template only for a customer who prefers English, and first for them
         and app.template_locale_ok(t.locale, app.customer_locale(p_org, p_contact, p_lead))
       order by (t.locale = 'en') desc, t.created_at, t.id
       limit 1;
      if v_template is null then
        v_outcome := coalesce(v_outcome, 'no_template');
        continue;
      end if;
      v_problem := app.message_template_sendable(p_org, v_template);
      if v_problem is not null then
        perform app.message_send_refused(p_org, v_template, v_problem);
        v_outcome := 'template:' || left(regexp_replace(v_problem, '[^a-z_]', '_', 'g'), 40);
        v_template := null;
        continue;
      end if;
      -- review 1 / owner (280) ג: 200 a business day, one per address a business day (no key = nothing); a taken address
      -- ends here, so the same person never gets the reply on another channel the same day
      v_take := app.instant_reply_take(p_org, v_channel, case when v_channel = 'email' then v_typed_email else v_typed_phone end);
      if v_take <> 'ok' then
        v_outcome := v_take;
        exit;
      end if;
      v_job := app.enqueue_job(p_org, 'message.send',
        jsonb_build_object('channel', v_channel, 'message_type', 'instant_reply', 'template_id', v_template,
                           'form_submission_id', v_submission,
                           'event_at', to_char(v_deadline at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
        || case when p_lead is not null then jsonb_build_object('lead_id', p_lead) else jsonb_build_object('contact_id', p_contact) end,
        null);
      v_outcome := 'queued';
      exit;
    end loop;
  end if;

  update app.instant_replies r set outcome = v_outcome, job_id = v_job where r.submission_id = v_submission;
  return v_outcome;
end;
$function$;

-- the body as built before this file (pg_get_functiondef); HEB-07: an English template's values and envelope in English (two places, nothing else)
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
      select dl.owner_id, dl.team_id into v_file_owner, v_file_team from public.deals dl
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
  if not (v_type = any (app.service_message_types())) then
    -- HEB-07: an English template gets the envelope in English
    v_subject := case when v_template.locale = 'en' then app.email_marketing_subject_en(v_subject) else app.email_marketing_subject(v_subject) end;
    v_body := case when v_template.locale = 'en' then app.email_marketing_body_en(v_body) else app.email_marketing_body(v_body) end;
    v_links := v_links || jsonb_build_object('קישור הסרה', '/f/unsub/');
  end if;
  -- only the links the subject or the body holds
  select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) into v_links
    from jsonb_each_text(v_links) as e(k, v) where strpos(v_body || v_subject, '{' || k || '}') > 0;
  if v_links <> '{}'::jsonb and v_site is null then
    return jsonb_build_object('refused', 'site_url');
  end if;

  -- judged with placeholders of the tokens' exact length before anything is minted
  v_text := app.sms_fill(v_body, v_values || (select coalesce(jsonb_object_agg(k, v_site || v || v_placeholder), '{}'::jsonb)
                                                 from jsonb_each_text(v_links) as e(k, v)), v_gender);
  v_subject_out := app.sms_fill(v_subject, v_values || (select coalesce(jsonb_object_agg(k, v_site || v || v_placeholder), '{}'::jsonb)
                                                          from jsonb_each_text(v_links) as e(k, v)), v_gender);
  if app.sms_unfilled_in(v_body, v_values || (select coalesce(jsonb_object_agg(k, 'x'), '{}'::jsonb)
                                                from jsonb_each_text(v_links) as e(k, v)), v_gender)
     or app.sms_unfilled_in(v_subject, v_values || (select coalesce(jsonb_object_agg(k, 'x'), '{}'::jsonb)
                                                      from jsonb_each_text(v_links) as e(k, v)), v_gender) then
    return jsonb_build_object('refused', 'unfilled_field');
  end if;
  v_problem := app.message_filled_problem('email', v_type, v_subject_out, v_text);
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
  v_text := app.sms_fill(v_body, v_values, v_gender);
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
                            'attachments', v_attachments);
end;
$function$;

-- the body as built before this file (pg_get_functiondef); HEB-07: an English template's values and envelope in English (two places, nothing else)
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
    -- HEB-07: an English template gets the envelope in English
    v_body := case when v_template.locale = 'en' then app.sms_marketing_envelope_en(v_body) else app.sms_marketing_envelope(v_body) end;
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

-- ----------------------------------------------------------------------------
-- Once: the English counterparts for the businesses that already have a customer who prefers English (inserts only;
-- each business in its own block; a business that cannot write is skipped inside the seeder)
-- ----------------------------------------------------------------------------
do $$
declare
  v_org uuid;
begin
  for v_org in
    select c.organization_id from public.contacts c where c.preferred_locale = 'en' and c.deleted_at is null
    union
    select l.organization_id from public.leads l where l.preferred_locale = 'en' and l.deleted_at is null
  loop
    begin
      perform app.seed_english_notice_templates(v_org, null, null, true);
    exception when others then
      raise warning 'English templates not seeded for business % (SQLSTATE %)', v_org, sqlstate;
    end;
  end loop;
end;
$$;
