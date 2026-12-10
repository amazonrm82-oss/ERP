-- =============================================================================
-- HEB-07, owner's answer (678) ב (10 December 2026): an English customer never gets a Hebrew message the system chose;
-- when no English template is found nothing is sent and the owners and admins are told, once a business, kind and day
-- =============================================================================
-- (678) ב. app.template_locale_ok (021465) becomes strict: for a customer who prefers English only an English template
-- counts; for anyone else, exactly as before, anything but English. The eight choosers call it, so each takes an English
-- template on the first channel of its own order that has one (an English template on a later channel is used; the lead's
-- interim choice) and otherwise chooses nothing, which each job already records as its `no_template` outcome (PKG-03 has no
-- outcome: its row ends with no job). The chooser bodies are unchanged; the "English first" order key they hold is now
-- a no-op. For a Hebrew customer nothing changes.
-- The owners and admins are told by AFTER triggers on the eight outcome rows (app.meeting_customer_messages,
-- app.punch_card_customer_notices, app.signature_customer_reminders, app.quote_reminders, app.collection_reminders_sent,
-- app.review_requests, app.instant_replies, app.document_messages), only for an English customer and only when the language
-- is the reason (app.english_template_gap: on a channel the customer can be reached by, an active Hebrew template of the kind
-- and no active English one): one `system` notice to the active owners and admins through app.english_template_missing,
-- at most once a business, kind and business day (the dedupe table of app.message_send_refused, app.message_refusal_notices,
-- reason 'english_missing:<kind>'), never per message; a row another transaction holds is skipped, never waited for
-- (review 6). A notice never fails the job's write (every trigger body has its own exception block; 40P01, 40001 and 55P03
-- are raised again). The gap judges each chooser's own channels and SMS rule and the person it reads (review 5).
-- Review 1: the owner can always put an English template back: public.english_template_restore(org, kind, channel) (owners
-- and admins of a writable business, the template write rule) adds the English DRAFT counterpart of a Hebrew system
-- template the business holds, whatever app.english_template_seeds or the seeders' room of 40 say; only the real cap of 50
-- (app.message_templates_cap, hint message_templates:max) and the name rule hold (a taken name gets " 2" .. " 9", else hint
-- english_template:name_taken). Audited as any template insert (app.audit_row names the person). The settings page offers
-- it as "הוספת תבנית באנגלית" and the notice says where. Review 2: a person's own document send to an English customer
-- with no English template answers hint document_message:no_english_template (app.document_message_enqueue, the body of
-- 021465 with that one branch added); the owners and admins are told through public.document_english_template_missing (687).
-- No statement starts with drop; nothing is deleted; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- (678) ב: for a customer who prefers English only an English template counts; for anyone else nothing changes (never an
-- English template)
-- ----------------------------------------------------------------------------
create or replace function app.template_locale_ok(p_template_locale text, p_customer_locale text) returns boolean
language sql immutable
set search_path = ''
as $$
  select case when p_customer_locale is not distinct from 'en' then p_template_locale is not distinct from 'en'
              else p_template_locale is distinct from 'en' end
$$;
revoke all on function app.template_locale_ok(text, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- (678) ב, (685) ב: was the customer's language the reason nothing was chosen? True only for a customer who prefers
-- English, read as the chooser reads them (the live contact, else the deal's live contact, else the live lead), when the
-- FIRST channel the chooser can reach them on (its own order: p_first, then the person's preferred channel when the
-- chooser starts with it, then p_channels; an address for it, and for SMS the chooser's own rule p_sms_ok) holds an active
-- template of one of the kinds that is not English and no active English one (review 5, owner (685) ב).
-- ----------------------------------------------------------------------------
create or replace function app.english_template_gap(p_org uuid, p_kinds text[], p_channels text[], p_sms_ok boolean,
                                                    p_contact uuid, p_lead uuid, p_deal uuid default null,
                                                    p_use_preferred boolean default false, p_first text default null)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_locale text;
  v_email text;
  v_phone text;
  v_preferred text;
  v_found boolean := false;
  v_channel text;
  v_try text;
begin
  if p_contact is not null then
    select true, c.preferred_locale, nullif(btrim(coalesce(c.email, '')), ''), nullif(btrim(coalesce(c.phone_e164, '')), ''), c.preferred_channel
      into v_found, v_locale, v_email, v_phone, v_preferred
      from public.contacts c
     where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null;
  end if;
  if not coalesce(v_found, false) and p_deal is not null then
    select true, c.preferred_locale, nullif(btrim(coalesce(c.email, '')), ''), nullif(btrim(coalesce(c.phone_e164, '')), ''), c.preferred_channel
      into v_found, v_locale, v_email, v_phone, v_preferred
      from public.deals d
      join public.contacts c on c.organization_id = d.organization_id and c.id = d.contact_id and c.deleted_at is null
     where d.organization_id = p_org and d.id = p_deal and d.deleted_at is null;
  end if;
  if not coalesce(v_found, false) and p_lead is not null then
    select true, l.preferred_locale, nullif(btrim(coalesce(l.email, '')), ''), nullif(btrim(coalesce(l.phone_e164, '')), ''), l.preferred_channel
      into v_found, v_locale, v_email, v_phone, v_preferred
      from public.leads l
     where l.organization_id = p_org and l.id = p_lead and l.deleted_at is null;
  end if;
  if not coalesce(v_found, false) or v_locale is distinct from 'en' then
    return false;
  end if;
  foreach v_try in array array[p_first, case when p_use_preferred then v_preferred end] || p_channels loop
    continue when v_try is null or not (v_try = any (p_channels));
    if (case v_try when 'email' then v_email is not null
                   when 'sms' then v_phone is not null and coalesce(p_sms_ok, false)
                   when 'whatsapp' then v_phone is not null
                   else false end) then
      v_channel := v_try;
      exit;
    end if;
  end loop;
  if v_channel is null then
    return false;
  end if;
  return exists (select 1 from public.message_templates t
                  where t.organization_id = p_org and t.channel = v_channel and t.is_active
                    and t.notice_kind = any (p_kinds) and t.locale is distinct from 'en')
     and not exists (select 1 from public.message_templates t
                      where t.organization_id = p_org and t.channel = v_channel and t.is_active
                        and t.notice_kind = any (p_kinds) and t.locale = 'en');
end;
$$;
revoke all on function app.english_template_gap(uuid, text[], text[], boolean, uuid, uuid, uuid, boolean, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- (678) ב: one `system` notice to the active owners and admins that a message to a customer who prefers English was not
-- sent for want of an English template; at most once a business, kind and business day (app.message_send_refused's table)
-- ----------------------------------------------------------------------------
create or replace function app.english_template_missing(p_org uuid, p_kind text) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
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
$$;
revoke all on function app.english_template_missing(uuid, text) from public, anon, authenticated, service_role;

-- tell, when the language is the reason; never fails the job's write
create or replace function app.english_template_tell(p_org uuid, p_kinds text[], p_kind text, p_channels text[], p_sms_ok boolean,
                                                     p_contact uuid, p_lead uuid, p_deal uuid default null,
                                                     p_use_preferred boolean default false, p_first text default null)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if app.english_template_gap(p_org, p_kinds, p_channels, p_sms_ok, p_contact, p_lead, p_deal, p_use_preferred, p_first) then
    perform app.english_template_missing(p_org, p_kind);
  end if;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'english_template_tell: % (business %)', sqlstate, p_org;
end;
$$;
revoke all on function app.english_template_tell(uuid, text[], text, text[], boolean, uuid, uuid, uuid, boolean, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- (678) ב: the eight outcome rows. Each passes its chooser's channels, its SMS rule and the person it reads (review 5),
-- and each body has its own exception block (review 7)
-- ----------------------------------------------------------------------------
-- CAL-12: the meeting's contact, else its lead; SMS and email; SMS while the business's SMS channel is open
-- (as app.meeting_customer_template)
create or replace function app.meeting_customer_messages_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_contact uuid;
  v_lead uuid;
begin
  select m.contact_id, m.lead_id into v_contact, v_lead
    from public.meetings m where m.organization_id = new.organization_id and m.id = new.meeting_id;
  perform app.english_template_tell(new.organization_id, array['meeting_' || new.kind], 'meeting_' || new.kind,
                                    array['sms', 'email'], app.sms_channel_open(new.organization_id), v_contact, v_lead, null, true);
  return null;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'meeting_customer_messages_english: % (meeting %)', sqlstate, new.meeting_id;
    return null;
end;
$$;
revoke all on function app.meeting_customer_messages_english() from public, anon, authenticated, service_role;
create or replace trigger meeting_customer_messages_english after insert or update of outcome on app.meeting_customer_messages
  for each row when (new.outcome = 'no_template') execute function app.meeting_customer_messages_english();

-- PKG-03 / PKG-06: a row ended with nothing chosen for one of its people (the holder and the payer, or the payer only, as
-- app.punch_card_notice_targets decides; the holder is judged again here because that function leaves out a holder with no
-- template); SMS, WhatsApp and email; SMS while the business's SMS channel is open (as app.punch_card_notice_template)
create or replace function app.punch_card_customer_notices_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_card public.punch_cards;
  v_to text;
  v_target uuid;
begin
  select * into v_card from public.punch_cards c where c.organization_id = new.organization_id and c.id = new.card_id;
  if v_card.id is null then
    return null;
  end if;
  select s.notices_to into v_to from public.punch_card_alert_settings s where s.organization_id = new.organization_id;
  foreach v_target in array array[
    case when not (coalesce(v_to, 'both') = 'payer'
                   and ((v_card.payer_contact_id is not null and v_card.payer_contact_id is distinct from v_card.contact_id)
                        or v_card.payer_company_id is not null))
         then v_card.contact_id end,
    case when v_card.payer_contact_id is distinct from v_card.contact_id then v_card.payer_contact_id end]
  loop
    continue when v_target is null;
    continue when exists (select 1 from app.punch_card_notice_template(new.organization_id, v_target, new.kind));
    perform app.english_template_tell(new.organization_id, array['punch_card_' || new.kind], 'punch_card_' || new.kind,
                                      array['sms', 'whatsapp', 'email'], app.sms_channel_open(new.organization_id),
                                      v_target, null, null, true);
  end loop;
  return null;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'punch_card_customer_notices_english: % (card %)', sqlstate, new.card_id;
    return null;
end;
$$;
revoke all on function app.punch_card_customer_notices_english() from public, anon, authenticated, service_role;
create or replace trigger punch_card_customer_notices_english after update of done_at on app.punch_card_customer_notices
  for each row when (old.done_at is null and new.done_at is not null and not new.covered and new.closed_reason is null)
  execute function app.punch_card_customer_notices_english();

-- SGN-03: the lead, else the contact, else the deal's live contact (as app.send_signature_customer_reminders); SMS and
-- email; SMS while the business's SMS channel is open (as app.signature_customer_template)
create or replace function app.signature_customer_reminders_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_doc public.signature_documents;
  v_contact uuid;
begin
  select * into v_doc from public.signature_documents d where d.organization_id = new.organization_id and d.id = new.document_id;
  if v_doc.id is null then
    return null;
  end if;
  -- review N3: the person app.send_signature_customer_reminders reads (the lead, else the contact, else the deal's live
  -- contact), handed over as the chooser takes them: a binned contact is nobody, never the deal's
  if v_doc.lead_id is not null then
    perform app.english_template_tell(new.organization_id, array['signature_reminder'], 'signature_reminder',
                                      array['sms', 'email'], app.sms_channel_open(new.organization_id), null, v_doc.lead_id, null, true);
  else
    v_contact := v_doc.contact_id;
    if v_contact is null and v_doc.deal_id is not null then
      select dl.contact_id into v_contact from public.deals dl
       where dl.organization_id = v_doc.organization_id and dl.id = v_doc.deal_id and dl.deleted_at is null;
    end if;
    if v_contact is not null then
      perform app.english_template_tell(new.organization_id, array['signature_reminder'], 'signature_reminder',
                                        array['sms', 'email'], app.sms_channel_open(new.organization_id),
                                        v_contact, null, null, true);
    end if;
  end if;
  return null;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'signature_customer_reminders_english: % (document %)', sqlstate, new.document_id;
    return null;
end;
$$;
revoke all on function app.signature_customer_reminders_english() from public, anon, authenticated, service_role;
create or replace trigger signature_customer_reminders_english after insert or update of outcome on app.signature_customer_reminders
  for each row when (new.outcome = 'no_template') execute function app.signature_customer_reminders_english();

-- QUO-18: the quote's customer (app.quote_message_customer, as app.send_quote_reminders); email and SMS; SMS while the
-- business's SMS channel is open (as app.quote_reminder_template)
create or replace function app.quote_reminders_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
  v_contact uuid;
  v_first text;
begin
  select * into v_quote from public.quotes q where q.organization_id = new.organization_id and q.id = new.quote_id;
  if v_quote.id is null then
    return null;
  end if;
  v_contact := app.quote_message_customer(v_quote);
  -- review N3: the first channel app.quote_reminder_template reaches (the one a person last sent on, then email, then SMS;
  -- an email of its plain shape, SMS with a phone while the SMS channel is open), handed over as the only channel
  select o.ch into v_first
    from public.contacts cu
    cross join lateral (
      select ch, ord from (values ((select j.payload ->> 'channel' from app.jobs j
                                     where j.organization_id = v_quote.organization_id and j.kind = 'message.send'
                                       and j.payload ->> 'quote_id' = v_quote.id::text
                                       and (j.payload ? 'reply_to_user_id' or j.payload ? 'sent_by_user_id')
                                     order by j.created_at desc, j.id desc limit 1), 0),
                               ('email', 1), ('sms', 2)) v(ch, ord)
       where ch in ('email', 'sms')
    ) o
   where cu.organization_id = v_quote.organization_id and cu.id = v_contact and cu.deleted_at is null
     and case when o.ch = 'email' then btrim(coalesce(cu.email, '')) ~ '^[^@[:space:]]+@[^@[:space:]]+$'
              else nullif(btrim(coalesce(cu.phone_e164, '')), '') is not null
                   and app.sms_channel_open(v_quote.organization_id) end
   order by o.ord
   limit 1;
  if v_first is not null then
    perform app.english_template_tell(new.organization_id, array['quote_reminder'], 'quote_reminder',
                                      array[v_first], true, v_contact, null);
  end if;
  return null;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'quote_reminders_english: % (quote %)', sqlstate, new.quote_id;
    return null;
end;
$$;
revoke all on function app.quote_reminders_english() from public, anon, authenticated, service_role;
create or replace trigger quote_reminders_english after insert or update of outcome on app.quote_reminders
  for each row when (new.outcome = 'no_template') execute function app.quote_reminders_english();

-- COL-07: the document's contact, else its deal's contact (as app.collection_customer_message); SMS and email; SMS while
-- app.collection_sms_room holds (its own rule)
create or replace function app.collection_reminders_sent_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_doc public.accounting_documents;
begin
  select * into v_doc from public.accounting_documents d where d.organization_id = new.organization_id and d.id = new.document_id;
  if v_doc.id is null then
    return null;
  end if;
  if v_doc.contact_id is not null then
    perform app.english_template_tell(new.organization_id, array['collection_reminder'], 'collection_reminder',
                                      array['sms', 'email'], app.collection_sms_room(new.organization_id), v_doc.contact_id, null, null, true);
  else
    perform app.english_template_tell(new.organization_id, array['collection_reminder'], 'collection_reminder',
                                      array['sms', 'email'], app.collection_sms_room(new.organization_id), null, null,
                                      v_doc.deal_id, true);
  end if;
  return null;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'collection_reminders_sent_english: % (document %)', sqlstate, new.document_id;
    return null;
end;
$$;
revoke all on function app.collection_reminders_sent_english() from public, anon, authenticated, service_role;
create or replace trigger collection_reminders_sent_english after insert or update of customer_outcome on app.collection_reminders_sent
  for each row when (new.customer_outcome = 'no_template') execute function app.collection_reminders_sent_english();

-- RET-02: the request's own person; SMS and email; SMS while app.collection_sms_room holds (as app.review_request_person)
create or replace function app.review_requests_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.english_template_tell(new.organization_id, array['review_request'], 'review_request',
                                    array['sms', 'email'], app.collection_sms_room(new.organization_id), new.contact_id, new.lead_id, null, true);
  return null;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'review_requests_english: % (request %)', sqlstate, new.id;
    return null;
end;
$$;
revoke all on function app.review_requests_english() from public, anon, authenticated, service_role;
create or replace trigger review_requests_english after insert or update of outcome on app.review_requests
  for each row when (new.outcome = 'no_template') execute function app.review_requests_english();

-- SPD-04: the inquiry's lead (a contact made while the leads module is off is not told: accepted); SMS and email; SMS with
-- the business's `sms` key (as app.instant_reply_queue)
create or replace function app.instant_replies_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_lead uuid;
  v_payload jsonb;
  v_phone text;
  v_email text;
  v_first text;
begin
  select s.lead_id, s.payload into v_lead, v_payload from public.form_submissions s
   where s.organization_id = new.organization_id and s.id = new.submission_id;
  select l.phone_e164, l.email into v_phone, v_email
    from public.leads l where l.organization_id = new.organization_id and l.id = v_lead and l.deleted_at is null;
  -- review N3: as app.instant_reply_queue: SMS when the typed phone is the record's and the business has `sms`, else
  -- email when the typed email is the record's; the first of them is the only channel
  if v_phone is not null
     and app.normalize_phone(nullif(btrim(coalesce(v_payload ->> 'phone', '')), '')) = v_phone
     and coalesce(app.org_has_feature(new.organization_id, 'sms'), false) then
    v_first := 'sms';
  elsif v_email is not null
     and nullif(lower(btrim(coalesce(v_payload ->> 'email', ''))), '') = lower(btrim(v_email))
     and lower(btrim(coalesce(v_payload ->> 'email', ''))) ~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    v_first := 'email';
  end if;
  if v_first is not null then
    -- review L1: only the kind the queue looked for (app.instant_reply_queue's rule, judged at the same transaction time)
    perform app.english_template_tell(new.organization_id,
                                      array[case when app.response_deadline(new.organization_id, now(), 0) <= now()
                                                 then 'instant_reply_open' else 'instant_reply_closed' end],
                                      'instant_reply', array[v_first], true, null, v_lead);
  end if;
  return null;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'instant_replies_english: % (submission %)', sqlstate, new.submission_id;
    return null;
end;
$$;
revoke all on function app.instant_replies_english() from public, anon, authenticated, service_role;
create or replace trigger instant_replies_english after insert or update of outcome on app.instant_replies
  for each row when (new.outcome = 'no_template') execute function app.instant_replies_english();

-- DOC-15: the document's customer (app.document_message_customer) on the one channel app.document_message_auto chose (kept
-- on the row; email when the customer has one, else SMS, which it chose only with app.collection_sms_room)
-- Accepted (review L3): an automatic DOC-15 document whose Hebrew and English templates are both off tells no one (the
-- button path does); nothing goes out in Hebrew either way.
create or replace function app.document_messages_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_doc public.accounting_documents;
begin
  select * into v_doc from public.accounting_documents d where d.organization_id = new.organization_id and d.id = new.document_id;
  if v_doc.id is not null and new.channel is not null then
    perform app.english_template_tell(new.organization_id, array['document_link'], 'document_link',
                                      array[new.channel], true, app.document_message_customer(v_doc), null);
  end if;
  return null;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'document_messages_english: % (document %)', sqlstate, new.document_id;
    return null;
end;
$$;
revoke all on function app.document_messages_english() from public, anon, authenticated, service_role;
create or replace trigger document_messages_english after insert or update of outcome on app.document_messages
  for each row when (new.outcome = 'no_template') execute function app.document_messages_english();

-- ----------------------------------------------------------------------------
-- Review 1: the owner puts an English system template back. Owners and admins of a writable business (the template write
-- rule; app.is_admin keeps the second-step and support-session rules), for a kind and channel the business holds a Hebrew
-- system template of. Whatever app.english_template_seeds or the seeders' room of 40 say; the real cap of 50 holds
-- (app.message_templates_cap) and the name rule: the DRAFT name, else with " 2" .. " 9", else english_template:name_taken.
-- Answers {status: added|exists, id}; an English one the business still holds (active or not) is answered, never doubled.
-- ----------------------------------------------------------------------------
create or replace function public.english_template_restore(p_org uuid, p_kind text, p_channel text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_text record;
  v_id uuid;
  v_name text;
  i integer;
begin
  if p_org is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_writable(p_org), false) then
    raise exception 'the business cannot write' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  select * into v_text from app.english_notice_texts() e where e.notice_kind = p_kind and e.channel = p_channel;
  if not found or not exists (select 1 from public.message_templates t
                               where t.organization_id = p_org and t.notice_kind = p_kind and t.channel = p_channel
                                 and t.locale is distinct from 'en') then
    raise exception 'no Hebrew system template of this kind' using errcode = 'P0001', hint = 'english_template:no_hebrew';
  end if;
  -- one writer at a time per business: the cap's own lock (app.message_templates_cap takes it again)
  perform pg_advisory_xact_lock(hashtextextended('message_templates:' || p_org::text, 0));
  select t.id into v_id from public.message_templates t
   where t.organization_id = p_org and t.notice_kind = p_kind and t.channel = p_channel and t.locale = 'en'
   order by t.is_active desc, t.created_at, t.id
   limit 1;
  if v_id is not null then
    return jsonb_build_object('status', 'exists', 'id', v_id);
  end if;
  for i in 1 .. 9 loop
    v_name := case when i = 1 then v_text.name else v_text.name || ' ' || i end;
    exit when not exists (select 1 from public.message_templates t where t.organization_id = p_org and lower(t.name) = lower(v_name));
    v_name := null;
  end loop;
  if v_name is null then
    raise exception 'the template name is taken' using errcode = 'P0001', hint = 'english_template:name_taken';
  end if;
  insert into public.message_templates (organization_id, name, channel, message_type, subject, body, locale, notice_kind,
                                        wording_version)
  values (p_org, v_name, v_text.channel, v_text.message_type, v_text.subject, v_text.body, 'en', v_text.notice_kind,
          'en-draft-1')
  returning id into v_id;
  insert into app.english_template_seeds (organization_id, notice_kind, channel)
  values (p_org, p_kind, p_channel)
  on conflict do nothing;
  return jsonb_build_object('status', 'added', 'id', v_id);
end;
$$;
revoke all on function public.english_template_restore(uuid, text, text) from public, anon, service_role;
grant execute on function public.english_template_restore(uuid, text, text) to authenticated;

-- ----------------------------------------------------------------------------
-- Review 2: the body of 021465 with one branch: an English customer whose document template has only a non-English active
-- version is told so (hint document_message:no_english_template); the raise writes nothing, so the notice goes separately (687).
-- ----------------------------------------------------------------------------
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
    -- review L2: a full list first (no template can be added, English or not)
    if app.document_template_list_full(p_org, 'email') then
      raise exception 'the template list is full' using errcode = 'P0001', hint = 'document_message:templates_full';
    end if;
    -- review N4: an English customer with no active English template, whatever the Hebrew one's state; review L2: when the
    -- list is full no English template can be added either, so the person is told the list is full
    if app.customer_locale(p_org, v_contact) = 'en' then
      if not exists (select 1 from public.message_templates t
                      where t.organization_id = p_org and t.notice_kind = 'document_link' and t.channel = 'email'
                        and t.locale = 'en')
         and (select count(*) from public.message_templates t where t.organization_id = p_org) >= 50 then
        raise exception 'the template list is full' using errcode = 'P0001', hint = 'document_message:templates_full';
      end if;
      raise exception 'no English email template for documents' using errcode = 'P0001',
        hint = 'document_message:no_english_template';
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

-- ----------------------------------------------------------------------------
-- Owner (685) ב: no channel fallback for an English customer. Every chooser picks the channel exactly as it does for anyone
-- (the first channel in its order it can reach the customer on: an address, and its SMS rule); when that channel has no
-- active English template nothing is sent (no other channel) and the (678) notice goes. Hebrew customers are unchanged.
-- The bodies are 021465's, each with only the (685) lines; app.document_message_auto already takes one channel.
-- ----------------------------------------------------------------------------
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
     -- HEB-07 (685) ב: an English customer only on the first channel the chooser can reach them on
     and (cu.preferred_locale is distinct from 'en' or o.ord = (
           select min(f.ord) from (values (cu.preferred_channel, 0), ('sms', 1), ('email', 2)) f(ch, ord)
            where f.ch in ('sms', 'email')
              and nullif(btrim(case when f.ch = 'email' then cu.email else cu.phone_e164 end), '') is not null
              and (f.ch <> 'sms' or app.sms_channel_open(p_org))))
   order by o.ord, (t.locale = 'en') desc, t.created_at, t.id
   limit 1
$function$;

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
     -- HEB-07 (685) ב: an English customer only on the first channel the chooser can reach them on
     and (c.preferred_locale is distinct from 'en' or o.ord = (
           select min(f.ord) from (values (c.preferred_channel, 0), ('sms', 1), ('whatsapp', 2), ('email', 3)) f(ch, ord)
            where f.ch in ('sms', 'whatsapp', 'email')
              and nullif(btrim(case when f.ch = 'email' then c.email else c.phone_e164 end), '') is not null
              and (f.ch <> 'sms' or app.sms_channel_open(p_org))))
   order by o.ord, (t.locale = 'en') desc, t.created_at, t.id
   limit 1
$function$;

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
     -- HEB-07 (685) ב: an English customer only on the first channel the chooser can reach them on
     and (cu.preferred_locale is distinct from 'en' or o.ord = (
           select min(f.ord) from (values (cu.preferred_channel, 0), ('sms', 1), ('email', 2)) f(ch, ord)
            where f.ch in ('sms', 'email')
              and nullif(btrim(case when f.ch = 'email' then cu.email else cu.phone_e164 end), '') is not null
              and (f.ch <> 'sms' or app.sms_channel_open(p_org))))
   order by o.ord, (t.locale = 'en') desc, t.created_at, t.id
   limit 1
$function$;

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
     -- HEB-07 (685) ב: an English customer only on the first channel the chooser can reach them on
     and (cu.preferred_locale is distinct from 'en' or o.ord = (
           select min(f.ord) from (values ((select ch from last_sent), 0), ('email', 1), ('sms', 2)) f(ch, ord)
            where f.ch in ('email', 'sms')
              and case when f.ch = 'email' then btrim(coalesce(cu.email, '')) ~ '^[^@[:space:]]+@[^@[:space:]]+$'
                       else nullif(btrim(coalesce(cu.phone_e164, '')), '') is not null
                            and app.sms_channel_open(p_quote.organization_id) end))
   order by o.ord, (t.locale = 'en') desc, t.created_at, t.id
   limit 1
$function$;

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
      -- HEB-07 (685) ב: an English customer is reached on this channel or not at all (a block still moves on)
      exit when app.customer_locale(p_org, v_contact) = 'en'
            and not exists (select 1 from public.message_templates t
                             where t.organization_id = p_org and t.channel = v_try and t.is_active
                               and t.message_type = 'collection' and t.notice_kind = 'collection_reminder'
                               and t.locale = 'en');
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
      -- HEB-07 (685) ב: an English customer is reached on the first channel with an address or not at all
      exit when v_tpl is null and app.customer_locale(p_org, v_contact, v_lead) = 'en';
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
        -- HEB-07 (685) ב: an English customer is reached on the first channel or not at all
        exit when app.customer_locale(p_org, p_contact, p_lead) = 'en';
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

-- ----------------------------------------------------------------------------
-- Owner (687) ב: a person's send that app.document_message_enqueue refused with document_message:no_english_template also
-- tells the active owners and admins, with the (678) notice and its once-a-day dedupe. The enqueue's raise rolls back
-- whatever it wrote, so the server action calls this afterwards: whoever may send that document by the enqueue's own
-- rights (a writer of a writable business, the document's link rights through app.document_link_check, the documents
-- key), judged again that the document's customer prefers English and the business holds an active document email
-- template only in another language. Answers the number of people told (0 when nothing is missing or told already today).
-- ----------------------------------------------------------------------------
create or replace function public.document_english_template_missing(p_org uuid, p_document uuid) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_doc public.accounting_documents;
  v_contact uuid;
begin
  if auth.uid() is null or p_org is null or p_document is null or not app.can_write(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  v_doc := app.document_link_check(p_org, p_document);
  if not coalesce(app.org_has_feature(p_org, 'documents'), false) then
    return 0;
  end if;
  v_contact := app.document_message_customer(v_doc);
  -- review N4: in step with the enqueue's branch (no active English template, whatever the Hebrew one's state)
  if v_contact is null or app.customer_locale(p_org, v_contact) <> 'en'
     or exists (select 1 from public.message_templates t
                 where t.organization_id = p_org and t.channel = 'email' and t.is_active
                   and t.notice_kind = 'document_link' and t.locale = 'en') then
    return 0;
  end if;
  return app.english_template_missing(p_org, 'document_link');
end;
$$;
revoke all on function public.document_english_template_missing(uuid, uuid) from public, anon, service_role;
grant execute on function public.document_english_template_missing(uuid, uuid) to authenticated;
