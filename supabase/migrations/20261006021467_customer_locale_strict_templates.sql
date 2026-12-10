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
-- reason 'english_missing:<kind>'), never per message. A notice never fails the job's write (own exception block; 40P01,
-- 40001 and 55P03 are raised again).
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
-- (678) ב: was the customer's language the reason nothing was chosen? True only for a customer who prefers English (the
-- contact while live, else the lead, as the choosers read them) when, on a channel the customer can be reached by (an
-- email for email, a phone for SMS and WhatsApp; SMS only while the business's SMS channel is open), the business holds an
-- active template of one of the kinds that is not English and no active English one.
-- ----------------------------------------------------------------------------
create or replace function app.english_template_gap(p_org uuid, p_kinds text[], p_contact uuid, p_lead uuid)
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
begin
  select c.preferred_locale, nullif(btrim(coalesce(c.email, '')), ''), nullif(btrim(coalesce(c.phone_e164, '')), '')
    into v_locale, v_email, v_phone
    from public.contacts c
   where p_contact is not null and c.organization_id = p_org and c.id = p_contact and c.deleted_at is null;
  if not found then
    select l.preferred_locale, nullif(btrim(coalesce(l.email, '')), ''), nullif(btrim(coalesce(l.phone_e164, '')), '')
      into v_locale, v_email, v_phone
      from public.leads l
     where p_lead is not null and l.organization_id = p_org and l.id = p_lead and l.deleted_at is null;
    if not found then
      return false;
    end if;
  end if;
  if v_locale is distinct from 'en' then
    return false;
  end if;
  return exists (
    select 1
      from (values ('email'), ('sms'), ('whatsapp')) ch(channel)
     where case ch.channel when 'email' then v_email is not null
                           when 'sms' then v_phone is not null and coalesce(app.sms_channel_open(p_org), false)
                           else v_phone is not null end
       and exists (select 1 from public.message_templates t
                    where t.organization_id = p_org and t.channel = ch.channel and t.is_active
                      and t.notice_kind = any (p_kinds) and t.locale is distinct from 'en')
       and not exists (select 1 from public.message_templates t
                        where t.organization_id = p_org and t.channel = ch.channel and t.is_active
                          and t.notice_kind = any (p_kinds) and t.locale = 'en'));
end;
$$;
revoke all on function app.english_template_gap(uuid, text[], uuid, uuid) from public, anon, authenticated, service_role;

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
         format('הודעה מסוג "%s" לא נשלחה ללקוח שמעדיף אנגלית, כי אין לה תבנית פעילה באנגלית. אפשר להוסיף או להפעיל תבנית באנגלית בהגדרות, בתבניות הודעה.', v_label),
         'message_template', null
    from public.memberships m
   where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin');
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function app.english_template_missing(uuid, text) from public, anon, authenticated, service_role;

-- tell, when the language is the reason; never fails the job's write
create or replace function app.english_template_tell(p_org uuid, p_kinds text[], p_kind text, p_contact uuid, p_lead uuid)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if app.english_template_gap(p_org, p_kinds, p_contact, p_lead) then
    perform app.english_template_missing(p_org, p_kind);
  end if;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'english_template_tell: % (business %)', sqlstate, p_org;
end;
$$;
revoke all on function app.english_template_tell(uuid, text[], text, uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- (678) ב: the eight outcome rows
-- ----------------------------------------------------------------------------
-- CAL-12: the meeting's contact, else its lead (as app.meeting_customer_template)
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
  perform app.english_template_tell(new.organization_id, array['meeting_' || new.kind], 'meeting_' || new.kind, v_contact, v_lead);
  return null;
end;
$$;
revoke all on function app.meeting_customer_messages_english() from public, anon, authenticated, service_role;
create or replace trigger meeting_customer_messages_english after insert or update of outcome on app.meeting_customer_messages
  for each row when (new.outcome = 'no_template') execute function app.meeting_customer_messages_english();

-- PKG-03 / PKG-06: a row ended with nothing chosen for one of its people (the holder and the payer, or the payer only, as
-- app.punch_card_notice_targets decides; the holder is judged again here because that function leaves out a holder with no
-- template)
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
                                      v_target, null);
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

-- SGN-03: the lead, else the contact, else the deal's live contact (as app.send_signature_customer_reminders)
create or replace function app.signature_customer_reminders_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_doc public.signature_documents;
  v_contact uuid;
begin
  select * into v_doc from public.signature_documents d where d.organization_id = new.organization_id and d.id = new.document_id;
  if v_doc.lead_id is null then
    v_contact := v_doc.contact_id;
    if v_contact is null and v_doc.deal_id is not null then
      select dl.contact_id into v_contact from public.deals dl
       where dl.organization_id = v_doc.organization_id and dl.id = v_doc.deal_id and dl.deleted_at is null;
    end if;
  end if;
  perform app.english_template_tell(new.organization_id, array['signature_reminder'], 'signature_reminder', v_contact, v_doc.lead_id);
  return null;
end;
$$;
revoke all on function app.signature_customer_reminders_english() from public, anon, authenticated, service_role;
create or replace trigger signature_customer_reminders_english after insert or update of outcome on app.signature_customer_reminders
  for each row when (new.outcome = 'no_template') execute function app.signature_customer_reminders_english();

-- QUO-18: the quote's customer (app.quote_message_customer, as app.send_quote_reminders)
create or replace function app.quote_reminders_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
begin
  select * into v_quote from public.quotes q where q.organization_id = new.organization_id and q.id = new.quote_id;
  if v_quote.id is not null then
    perform app.english_template_tell(new.organization_id, array['quote_reminder'], 'quote_reminder',
                                      app.quote_message_customer(v_quote), null);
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

-- COL-07: the document's contact, else its deal's contact (as app.collection_customer_message)
create or replace function app.collection_reminders_sent_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_doc public.accounting_documents;
  v_contact uuid;
begin
  select * into v_doc from public.accounting_documents d where d.organization_id = new.organization_id and d.id = new.document_id;
  v_contact := v_doc.contact_id;
  if v_contact is null and v_doc.deal_id is not null then
    select dl.contact_id into v_contact from public.deals dl
     where dl.organization_id = v_doc.organization_id and dl.id = v_doc.deal_id and dl.deleted_at is null;
  end if;
  perform app.english_template_tell(new.organization_id, array['collection_reminder'], 'collection_reminder', v_contact, null);
  return null;
end;
$$;
revoke all on function app.collection_reminders_sent_english() from public, anon, authenticated, service_role;
create or replace trigger collection_reminders_sent_english after insert or update of customer_outcome on app.collection_reminders_sent
  for each row when (new.customer_outcome = 'no_template') execute function app.collection_reminders_sent_english();

-- RET-02: the request's own person
create or replace function app.review_requests_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.english_template_tell(new.organization_id, array['review_request'], 'review_request', new.contact_id, new.lead_id);
  return null;
end;
$$;
revoke all on function app.review_requests_english() from public, anon, authenticated, service_role;
create or replace trigger review_requests_english after insert or update of outcome on app.review_requests
  for each row when (new.outcome = 'no_template') execute function app.review_requests_english();

-- SPD-04: the inquiry's lead (a contact made while the leads module is off is not told: accepted)
create or replace function app.instant_replies_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_lead uuid;
begin
  select s.lead_id into v_lead from public.form_submissions s
   where s.organization_id = new.organization_id and s.id = new.submission_id;
  perform app.english_template_tell(new.organization_id, array['instant_reply_open', 'instant_reply_closed'], 'instant_reply',
                                    null, v_lead);
  return null;
end;
$$;
revoke all on function app.instant_replies_english() from public, anon, authenticated, service_role;
create or replace trigger instant_replies_english after insert or update of outcome on app.instant_replies
  for each row when (new.outcome = 'no_template') execute function app.instant_replies_english();

-- DOC-15: the document's customer (app.document_message_customer, as app.document_message_auto)
create or replace function app.document_messages_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_doc public.accounting_documents;
begin
  select * into v_doc from public.accounting_documents d where d.organization_id = new.organization_id and d.id = new.document_id;
  if v_doc.id is not null then
    perform app.english_template_tell(new.organization_id, array['document_link'], 'document_link',
                                      app.document_message_customer(v_doc), null);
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
