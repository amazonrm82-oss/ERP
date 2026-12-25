-- =============================================================================
-- (821) א: automatic WhatsApp through the business's Meta-approved Cloud templates: an automation step, CAL-12's meeting
-- confirmation and reminders, COL-07's collection reminder (owner's answer of 23 December 2026)
-- =============================================================================
-- Owner (821) א: the three uses, against the fake provider, ONLY through Cloud templates Meta approved (a template that is not
-- approved is never sent), charged to the WhatsApp wallet (WA-06) at the message's price, under the SMS sender's conditions
-- (consent / service rule, sending hours, HEB-09, judged again at send time). PKG-03's WhatsApp path (021500) is the pattern:
-- a send row in app.whatsapp_sends marked `automatic` with its kind, chosen only when an approved template is marked for that
-- use; else the existing SMS and email choices, unchanged.
--
-- * public.whatsapp_cloud_templates.automatic_kind (null | meeting_confirm | meeting_moved | meeting_day | meeting_hour |
--   collection_reminder): owners and admins mark a template as the business's automatic message of that kind (column grant;
--   the table's update policy: owners/admins of a writable business). The guard (021500's body plus one rule) refuses a mark
--   on a template that is not a utility template with exactly 3 variables (meetings: {{1}} the customer's first name, {{2}}
--   the meeting's date, {{3}} its time; collection: {{1}} first name, {{2}} the document (type and number), {{3}} the amount
--   still owed), and a template carrying both marks (hint whatsapp_template:automatic). One marked template per business,
--   kind and language (unique index whatsapp_cloud_templates_automatic_one, 23505). The constraint is added not valid here
--   and validated in _whatsapp_automatic_validate.sql.
-- * app.whatsapp_sends.automatic: 'punch_card' | 'meeting' | 'collection' | 'automation' (constraint
--   whatsapp_sends_automatic_shape replaced, not valid here, validated in the next file): every automatic send is a template
--   send with no sender; meeting = a utility template, notice_kind meeting_<kind>, a lead or a contact; collection = a utility
--   template, notice_kind collection_reminder, a contact; automation = a utility or marketing template, no notice_kind, a lead
--   or a contact.
-- * app.whatsapp_automatic_ready(org, category, room) (definer, no grants): the WhatsApp path can send for the business: a
--   worker asked for the channel in the last day (app.message_channel_asked), the key whatsapp_inbox, a live verified
--   connection with a token (app.whatsapp_send_connection), a wallet loaded and not cleared, and, when p_room, a customer price
--   for the category and room for one charge (marketing never below 0, utility to minus app.whatsapp_service_overdraft()).
-- * app.whatsapp_customer_first(org, contact, lead): the first name the SMS composer fills (a contact's first_name, else the
--   first word of its full name; a lead's first word).
-- * app.whatsapp_meeting_values / app.whatsapp_collection_values / app.whatsapp_automation_values (definer, no grants): the
--   variables, each judged by app.whatsapp_variable_ok; dates, document labels in English for an English template
--   (app.message_values_english); null = cannot be filled. An automation template has 0..3 variables, filled in order from
--   {{1}} the customer's first name, {{2}} the business's display name (organizations.name), {{3}} the record's owner (a deal:
--   the deal's owner) while an active member who is not a viewer, else the business's name (lead's choice, DRAFT).
-- * app.whatsapp_automatic_template(org, contact, lead, kind) (definer, no grants): the approved, marked utility template
--   with 3 variables in the customer's language (app.template_locale_ok), for the live contact, else the live lead (CAL-12's
--   customer), with a phone and a first name Meta accepts, while app.whatsapp_automatic_ready(org, 'utility', true). Else null.
-- * app.whatsapp_automatic_enqueue (definer, no grants): one message.send (ids only) and its send row.
-- * CAL-12: app.meeting_customer_choice(org, contact, lead, notice, meeting): WhatsApp only when the customer PREFERS it, the
--   template above exists and the meeting's values fill; else app.meeting_customer_template (021467's body, unchanged).
--   app.meeting_customer_queue (021196's body) reads the choice; a WhatsApp choice skips app.message_template_sendable (a Cloud
--   template is judged by Meta's approval) and is queued through the enqueue above with payload {channel whatsapp,
--   message_type meeting_reminder, meeting_id, event_at, contact_id | lead_id}; the trust rule, the per-address and daily caps
--   and the outcomes are unchanged.
-- * COL-07: app.collection_customer_message (021467's body): for a contact who PREFERS WhatsApp, the business's approved
--   collection template, when its values fill and the number is not service-blocked on WhatsApp, goes first; else the SMS and
--   email choice as before (a contact reachable only by WhatsApp no longer ends 'no_address' / 'quota').
-- * Automation step send_whatsapp {template_id} on lead, contact and deal rules (app.run_automation_actions, 021520's body plus
--   one branch): app.automation_send_whatsapp queues one WhatsApp of an approved utility or marketing Cloud template of the
--   business (never a template the system sends itself: punch_card_kind or automatic_kind set) with at most 3 variables, to the
--   record (a deal: its live contact), one per rule, record and business day, a button press counted in the presser's 60 an
--   hour shared with the card (app.whatsapp_sent_last_hour, the card's lock). The job's message_type is
--   'requested_document' for a utility template (a service message) and 'marketing' for a marketing one, so the queue and
--   the composer judge consent as for the card. A business whose WhatsApp path is closed (no provider asked, no key, no number, a wallet never loaded or cleared)
--   fails the step (AUT-06 retries); an empty loaded wallet queues and the job waits for the wallet.
--   The save: trigger automations_whatsapp_step (invoker, a person's write of the steps or trigger) refuses a template that is
--   not the business's, a system template, an authentication template (hint automation:whatsapp_template), a plan without
--   whatsapp_inbox (hint feature:whatsapp_inbox), and on a payment-link or recurring-charge rule a template that is not
--   utility (hint automation:whatsapp_service).
-- * The service-only rule at send time, and the chain gap (backlog item 19, the review's finding). A rule triggered by a
--   failed or abandoned payment link (LNK-05) or a failed recurring charge (836) sends service messages only; until now only
--   the rule's OWN trigger was judged, so such a rule that started another rule (the explicit run_automation step, or the
--   change its step made firing another rule's trigger: AUT-12's chain) let that rule send a marketing message. The rule:
--   app.automation_service_only_reason(rule) answers 'payment_link' / 'recurring_charge' for the rule's own trigger, else
--   'chain' when ANY earlier rule of the run's chain (app.automation_chain, the rule ids that led to this run; set only while a
--   run's steps run, also on AUT-06's retry and a resumed wait) has such a trigger now, else null. The root cause of the run
--   decides, wherever it sits in the chain, and only the run's own ancestors count: a service rule started BY a marketing rule
--   is not narrowed (its own trigger already is). A session that sets the setting itself can only narrow its own sends.
--   app.automation_send_sms and app.automation_send_email (021614's bodies) read it instead of their two trigger lists (the
--   own-trigger warnings unchanged; the chain's: 'a rule started by a payment rule sends a service template only'); the
--   WhatsApp step reads it at run time (a template that is not utility), and the composer judges the rule's own trigger
--   again at send time (refusal service_only).
-- * public.whatsapp_job_compose (021525's body): the three automatic kinds are judged as their FUTURE SENDERS: meeting = the
--   SMS composer's CAL-12 rule (the queued row by job_id, the meeting still planned, not a block, at the queued start, in the
--   future, with the same customer; the key and the business's switch of that kind); collection = COL-07's rule (the queued
--   stage row by customer_job_id, app.collection_customer_refusal with the stage's offset); automation = the rule still exists
--   in the business (else automation_gone), its trigger's service rule, the payload's type matching the category; in every
--   kind the template still carries its mark (or none) and the values are filled again now (template_changed /
--   meeting_changed / document_changed / unfilled_field). Then the template path as for a person (approval, category, marketing
--   envelope, consent by category, the wallet charge). Pinned in test 479.
-- * app.job_payload_ok (021630's body): collection_document_id and automation_id are allowed on channel whatsapp too.
-- * Independent review: (1) one hourly cap of 60 a person across every business for the card and the step:
--   app.whatsapp_sent_last_hour(user) counts the card's sends and the button-pressed automation sends; app.whatsapp_send_enqueue
--   (021498's body, only its count line) and app.automation_send_whatsapp read it. (4) HEB-07 (685) ב for WhatsApp: an English
--   customer who prefers WhatsApp, whom WhatsApp can reach now, in a business that marked an approved template of the kind
--   only in another language (app.whatsapp_english_gap; a number service-blocked on WhatsApp is not reachable there) gets
--   nothing (no SMS or email instead); the outcome is no_template and the owners and admins are told once a business, kind and
--   day by app.whatsapp_english_missing (app.english_template_missing's dedupe table, a try-lock of its own, reason
--   english_missing:whatsapp_<kind>, a link to the WhatsApp settings), from the
--   two outcome triggers of 021467 (app.meeting_customer_messages_english, app.collection_reminders_sent_english: their bodies
--   plus one branch first). A business with no marked template of the kind, or whose WhatsApp path is closed, still falls to
--   SMS and email.
-- Sending hours, rates, caps and the HEB-09 pause are the queue's own checks (public.job_message_may_send, unchanged): a
-- template waits for the business's sending hours, a meeting reminder whose meeting starts before the opening goes.
-- No statement starts with drop (the two constraints are replaced with `alter table ... drop constraint if exists`); nothing
-- is deleted; no escaped code points. Every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The automatic mark on the business's WhatsApp templates
-- ----------------------------------------------------------------------------
alter table public.whatsapp_cloud_templates add column if not exists automatic_kind text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'whatsapp_cloud_templates_automatic_kind'
                  and conrelid = 'public.whatsapp_cloud_templates'::regclass) then
    alter table public.whatsapp_cloud_templates add constraint whatsapp_cloud_templates_automatic_kind
      check (automatic_kind is null
             or automatic_kind in ('meeting_confirm', 'meeting_moved', 'meeting_day', 'meeting_hour', 'collection_reminder')) not valid;
  end if;
end;
$$;
create unique index if not exists whatsapp_cloud_templates_automatic_one
  on public.whatsapp_cloud_templates (organization_id, automatic_kind, language) where automatic_kind is not null;
grant select (automatic_kind) on public.whatsapp_cloud_templates to authenticated;
grant update (automatic_kind) on public.whatsapp_cloud_templates to authenticated;
comment on column public.whatsapp_cloud_templates.automatic_kind is
  '(821) א: the business''s automatic WhatsApp of this kind (meeting_confirm | meeting_moved | meeting_day | meeting_hour | collection_reminder); a utility template with 3 variables';

-- ----------------------------------------------------------------------------
-- The automatic send rows: four kinds
-- ----------------------------------------------------------------------------
alter table app.whatsapp_sends drop constraint if exists whatsapp_sends_automatic_shape;
alter table app.whatsapp_sends add constraint whatsapp_sends_automatic_shape
  check ((automatic is null and notice_kind is null)
         or (automatic = 'punch_card' and notice_kind in ('low', 'expiry') and kind = 'template' and category = 'utility'
             and sent_by is null and contact_id is not null and lead_id is null)
         or (automatic = 'meeting' and notice_kind in ('meeting_confirm', 'meeting_moved', 'meeting_day', 'meeting_hour')
             and kind = 'template' and category = 'utility' and sent_by is null)
         or (automatic = 'collection' and notice_kind = 'collection_reminder' and kind = 'template' and category = 'utility'
             and sent_by is null and contact_id is not null and lead_id is null)
         or (automatic = 'automation' and notice_kind is null and kind = 'template' and category in ('utility', 'marketing')
             and sent_by is null)) not valid;

-- ----------------------------------------------------------------------------
-- The WhatsApp path can send for the business
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_automatic_ready(p_org uuid, p_category text, p_room boolean) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    app.message_channel_asked('whatsapp')
    and coalesce(app.org_has_feature(p_org, 'whatsapp_inbox'), false)
    and app.whatsapp_send_connection(p_org) is not null
    and exists (select 1 from app.whatsapp_balances b
                 where b.organization_id = p_org and b.loaded_at is not null and b.cleared_at is null
                   and (not p_room
                        or exists (select 1 from app.whatsapp_prices p
                                    where p.category = p_category and p.price_agorot is not null
                                      and b.balance_agorot - p.price_agorot
                                          >= case when p_category in ('marketing', 'authentication') then 0
                                                  else -app.whatsapp_service_overdraft() end))),
    false)
$$;
revoke all on function app.whatsapp_automatic_ready(uuid, text, boolean) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The customer's first name, as the SMS composer fills {שם פרטי}
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_customer_first(p_org uuid, p_contact uuid, p_lead uuid) returns text
language sql stable security definer
set search_path = ''
as $$
  select case
    when p_contact is not null then
      (select coalesce(nullif(btrim(coalesce(c.first_name, '')), ''), nullif(split_part(btrim(coalesce(c.full_name, '')), ' ', 1), ''))
         from public.contacts c where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null)
    when p_lead is not null then
      (select nullif(split_part(btrim(coalesce(l.full_name, '')), ' ', 1), '')
         from public.leads l where l.organization_id = p_org and l.id = p_lead and l.deleted_at is null)
  end
$$;
revoke all on function app.whatsapp_customer_first(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The values. Meetings: {{1}} first name, {{2}} the date, {{3}} the time (the business's zone). Null = cannot be filled
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_meeting_values(p_org uuid, p_meeting uuid, p_contact uuid, p_lead uuid, p_language text)
returns text[]
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_starts timestamptz;
  v_zone text;
  v_values jsonb;
  v_out text[];
begin
  select m.starts_at into v_starts from public.meetings m
   where m.organization_id = p_org and m.id = p_meeting and m.status = 'planned' and not m.is_block;
  if v_starts is null then
    return null;
  end if;
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = p_org;
  v_zone := coalesce(v_zone, 'Asia/Jerusalem');
  -- as the SMS composer fills {תאריך} and {שעה}
  v_values := jsonb_build_object('תאריך', app.sms_hebrew_date((v_starts at time zone v_zone)::date, true));
  if p_language = 'en' then
    v_values := app.message_values_english(v_values);
  end if;
  v_out := array[app.whatsapp_customer_first(p_org, p_contact, p_lead), v_values ->> 'תאריך',
                 to_char(v_starts at time zone v_zone, 'HH24:MI')];
  if exists (select 1 from unnest(v_out) x where x is null or not app.whatsapp_variable_ok(x)) then
    return null;
  end if;
  return v_out;
end;
$$;
revoke all on function app.whatsapp_meeting_values(uuid, uuid, uuid, uuid, text) from public, anon, authenticated, service_role;

-- Collection: {{1}} first name, {{2}} the document (its type's label and number), {{3}} the amount still owed now
create or replace function app.whatsapp_collection_values(p_org uuid, p_document uuid, p_contact uuid, p_language text)
returns text[]
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_doc public.accounting_documents;
  v_values jsonb;
  v_out text[];
begin
  select * into v_doc from public.accounting_documents d where d.organization_id = p_org and d.id = p_document;
  if v_doc.id is null or p_contact is null then
    return null;
  end if;
  -- as the SMS composer fills {מסמך} and {סכום}
  v_values := jsonb_build_object('מסמך', btrim(app.document_type_label(v_doc.doc_type) || coalesce(' ' || v_doc.number, '')),
                                 'סכום', app.sms_amount_text(app.document_balance(p_org, v_doc.id)));
  if p_language = 'en' then
    v_values := app.message_values_english(v_values);
  end if;
  v_out := array[app.whatsapp_customer_first(p_org, p_contact, null), v_values ->> 'מסמך', v_values ->> 'סכום'];
  if exists (select 1 from unnest(v_out) x where x is null or not app.whatsapp_variable_ok(x)) then
    return null;
  end if;
  return v_out;
end;
$$;
revoke all on function app.whatsapp_collection_values(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;

-- An automation's template: 0..3 variables, filled in order from {{1}} first name, {{2}} the business's display name, {{3}}
-- the record's owner (a deal: the deal's owner) while an active member who is not a viewer, else the business's name
create or replace function app.whatsapp_automation_values(p_org uuid, p_contact uuid, p_lead uuid, p_deal uuid, p_count integer)
returns text[]
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_business text;
  v_owner uuid;
  v_rep text;
  v_all text[];
  v_out text[];
begin
  if p_count is null or p_count < 0 or p_count > 3 then
    return null;
  end if;
  if p_count = 0 then
    return '{}'::text[];
  end if;
  select nullif(btrim(coalesce(o.name, '')), '') into v_business from public.organizations o where o.id = p_org;
  if p_deal is not null then
    select d.owner_id into v_owner from public.deals d where d.organization_id = p_org and d.id = p_deal and d.deleted_at is null;
  elsif p_contact is not null then
    select c.owner_id into v_owner from public.contacts c where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null;
  else
    select l.owner_id into v_owner from public.leads l where l.organization_id = p_org and l.id = p_lead and l.deleted_at is null;
  end if;
  if v_owner is not null and exists (select 1 from public.memberships m
                                      where m.organization_id = p_org and m.user_id = v_owner
                                        and m.status = 'active' and m.role <> 'viewer') then
    select nullif(btrim(coalesce(p.full_name, '')), '') into v_rep from public.profiles p where p.id = v_owner;
  end if;
  v_all := array[app.whatsapp_customer_first(p_org, p_contact, p_lead), v_business, coalesce(v_rep, v_business)];
  v_out := v_all[1:p_count];
  if exists (select 1 from unnest(v_out) x where x is null or not app.whatsapp_variable_ok(x)) then
    return null;
  end if;
  return v_out;
end;
$$;
revoke all on function app.whatsapp_automation_values(uuid, uuid, uuid, uuid, integer) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The business's approved, marked template of a kind for this customer, while WhatsApp can send to them
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_automatic_template(p_org uuid, p_contact uuid, p_lead uuid, p_kind text) returns uuid
language sql stable security definer
set search_path = ''
as $$
  with customer as (
    -- CAL-12's customer: the live contact, else the live lead
    select c.phone_e164, c.preferred_locale, app.whatsapp_customer_first(p_org, c.id, null) as first_name
      from public.contacts c
     where p_contact is not null and c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
    union all
    select l.phone_e164, l.preferred_locale, app.whatsapp_customer_first(p_org, null, l.id)
      from public.leads l
     where p_lead is not null and l.organization_id = p_org and l.id = p_lead and l.deleted_at is null
       and not exists (select 1 from public.contacts c
                        where p_contact is not null and c.organization_id = p_org and c.id = p_contact and c.deleted_at is null)
  )
  select t.id
    from customer cu
    join public.whatsapp_cloud_templates t
      on t.organization_id = p_org and t.automatic_kind = p_kind and t.status = 'approved'
     and t.category = 'utility' and t.variables = 3
     -- HEB-07: an English template only for a customer who prefers English, and only it for them
     and app.template_locale_ok(t.language, cu.preferred_locale)
   where nullif(btrim(coalesce(cu.phone_e164, '')), '') is not null
     and cu.first_name is not null and app.whatsapp_variable_ok(cu.first_name)
     and app.whatsapp_automatic_ready(p_org, 'utility', true)
   order by t.created_at, t.id
   limit 1
$$;
revoke all on function app.whatsapp_automatic_template(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Review (1): a person's WhatsApp messages in the last hour, across every business: the card's sends (app.whatsapp_sends.
-- sent_by) and the automation steps their button presses queued (payload pressed_by_user_id, channel whatsapp; read through
-- jobs_record_sms_presser_idx). The card and the step both count both, under the card's lock of the person
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_sent_last_hour(p_user uuid) returns integer
language sql stable security definer
set search_path = ''
as $$
  select ((select count(*) from app.whatsapp_sends s where s.sent_by = p_user and s.created_at > now() - interval '1 hour')
        + (select count(*) from app.jobs j
            where j.kind = 'message.send' and j.payload ? 'pressed_by_user_id'
              and (j.payload ->> 'pressed_by_user_id') = p_user::text and j.created_at > now() - interval '1 hour'
              and (j.payload ->> 'channel') = 'whatsapp'))::integer
$$;
revoke all on function app.whatsapp_sent_last_hour(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Review (4), HEB-07 (685) ב: was the customer's language the reason WhatsApp was not chosen? True only for a customer (the
-- live contact, else the live lead, as app.whatsapp_automatic_template reads them) who prefers WhatsApp and English, whom
-- WhatsApp can reach now (a phone that is not service-blocked on WhatsApp, a first name Meta accepts,
-- app.whatsapp_automatic_ready with room), while the business has
-- an approved marked template of the kind in another language and no approved marked English one. Then WhatsApp is the
-- customer's first reachable channel and nothing is sent (no other channel is tried). A business that never marked a template
-- of the kind, or whose WhatsApp path is closed, is not "reachable on WhatsApp": SMS and email are chosen as before
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_english_gap(p_org uuid, p_contact uuid, p_lead uuid, p_kind text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  with customer as (
    select c.phone_e164, c.preferred_locale, c.preferred_channel, app.whatsapp_customer_first(p_org, c.id, null) as first_name
      from public.contacts c
     where p_contact is not null and c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
    union all
    select l.phone_e164, l.preferred_locale, l.preferred_channel, app.whatsapp_customer_first(p_org, null, l.id)
      from public.leads l
     where p_lead is not null and l.organization_id = p_org and l.id = p_lead and l.deleted_at is null
       and not exists (select 1 from public.contacts c
                        where p_contact is not null and c.organization_id = p_org and c.id = p_contact and c.deleted_at is null)
  )
  select coalesce((
    select cu.preferred_channel is not distinct from 'whatsapp' and cu.preferred_locale is not distinct from 'en'
       and nullif(btrim(coalesce(cu.phone_e164, '')), '') is not null
       and cu.first_name is not null and app.whatsapp_variable_ok(cu.first_name)
       -- delta review (1): a number service-blocked on WhatsApp (or one that cannot be checked) is not reachable there,
       -- so the chooser moves on to SMS and email (meeting and collection messages are both service messages)
       and not coalesce(app.consent_service_blocked(p_org, 'whatsapp', cu.phone_e164), true)
       and exists (select 1 from public.whatsapp_cloud_templates t
                    where t.organization_id = p_org and t.automatic_kind = p_kind and t.status = 'approved'
                      and t.category = 'utility' and t.variables = 3 and t.language is distinct from 'en')
       and not exists (select 1 from public.whatsapp_cloud_templates t
                        where t.organization_id = p_org and t.automatic_kind = p_kind and t.status = 'approved'
                          and t.category = 'utility' and t.variables = 3 and t.language = 'en')
       and app.whatsapp_automatic_ready(p_org, 'utility', true)
      from customer cu limit 1), false)
$$;
revoke all on function app.whatsapp_english_gap(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Review (4): the owners' notice for that case, built like app.english_template_missing (the same dedupe table
-- app.message_refusal_notices, once a business, kind and business day; a try-lock of its own, key
-- 'english_missing:whatsapp_<org>:<kind>', taken the same way so a job never waits on another's notice) with its own reason
-- 'english_missing:whatsapp_<kind>', a text that says where a WhatsApp template is fixed, and entity_type
-- whatsapp_cloud_templates with the business's id (the bell's closed list opens the WhatsApp settings page, as owner (774) ב)
-- (app.english_template_gap reads public.message_templates only, and its text sends the owner to the message templates page)
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_english_missing(p_org uuid, p_kind text) returns integer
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
    when 'collection_reminder' then 'תזכורת לתשלום'
  end;
  if v_label is null then
    return 0;
  end if;
  select (now() at time zone app.intake_zone(o.timezone))::date into v_today from public.organizations o where o.id = p_org;
  if not found then
    return 0;
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('english_missing:whatsapp_' || p_org::text || ':' || p_kind, 0)) then
    return 0;
  end if;
  insert into app.message_refusal_notices as r (organization_id, template_key, reason, notified_on)
  values (p_org, '00000000-0000-0000-0000-000000000000'::uuid, 'english_missing:whatsapp_' || p_kind, v_today)
  on conflict (organization_id, template_key, reason)
    do update set notified_on = excluded.notified_on where r.notified_on < excluded.notified_on;
  if not found then
    return 0;
  end if;
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select m.organization_id, m.user_id, 'system', 'הודעה ללקוח לא נשלחה',
         format('הודעת WhatsApp מסוג "%s" לא נשלחה ללקוח שמעדיף אנגלית, כי אין לה תבנית WhatsApp מאושרת באנגלית. בהגדרות WhatsApp הוסיפו תבנית באנגלית, שלחו אותה לאישור Meta וסמנו אותה כהודעה אוטומטית.', v_label),
         'whatsapp_cloud_templates', p_org
    from public.memberships m
   where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin');
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function app.whatsapp_english_missing(uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The automatic send: the job (ids only) and its send row
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_automatic_enqueue(p_org uuid, p_contact uuid, p_lead uuid, p_deal uuid, p_automatic text,
                                                          p_notice_kind text, p_template uuid, p_category text,
                                                          p_variables text[], p_payload jsonb)
returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job uuid;
begin
  if num_nonnulls(p_contact, p_lead) <> 1 or p_template is null or p_variables is null then
    return null;
  end if;
  -- THE SENDER (public.whatsapp_job_compose) re-reads what the payload names and fills the values again
  v_job := app.enqueue_job(p_org, 'message.send',
                           jsonb_build_object('channel', 'whatsapp')
                           || case when p_contact is not null then jsonb_build_object('contact_id', p_contact)
                                   else jsonb_build_object('lead_id', p_lead) end
                           || case when p_deal is not null then jsonb_build_object('deal_id', p_deal) else '{}'::jsonb end
                           || coalesce(p_payload, '{}'::jsonb));
  insert into app.whatsapp_sends (job_id, organization_id, lead_id, contact_id, deal_id, kind, template_id, variables, category,
                                  sent_by, automatic, notice_kind)
  values (v_job, p_org, p_lead, p_contact, p_deal, 'template', p_template, p_variables, p_category, null, p_automatic,
          p_notice_kind);
  return v_job;
end;
$$;
revoke all on function app.whatsapp_automatic_enqueue(uuid, uuid, uuid, uuid, text, text, uuid, text, text[], jsonb)
  from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- CAL-12: the choice for one meeting message: the business's approved WhatsApp template when the customer prefers WhatsApp and
-- the meeting's values fill now; else app.meeting_customer_template (SMS and email, unchanged)
-- ----------------------------------------------------------------------------
create or replace function app.meeting_customer_choice(p_org uuid, p_contact uuid, p_lead uuid, p_notice text, p_meeting uuid)
returns table(template_id uuid, channel text, contact_id uuid, lead_id uuid)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_contact uuid;
  v_lead uuid;
  v_preferred text;
  v_wa uuid;
  v_language text;
begin
  select c.id, c.preferred_channel into v_contact, v_preferred
    from public.contacts c
   where p_contact is not null and c.organization_id = p_org and c.id = p_contact and c.deleted_at is null;
  if v_contact is null and p_lead is not null then
    select l.id, l.preferred_channel into v_lead, v_preferred
      from public.leads l where l.organization_id = p_org and l.id = p_lead and l.deleted_at is null;
  end if;
  if v_preferred = 'whatsapp' then
    v_wa := app.whatsapp_automatic_template(p_org, v_contact, v_lead, p_notice);
    if v_wa is not null then
      select t.language into v_language from public.whatsapp_cloud_templates t where t.organization_id = p_org and t.id = v_wa;
      if app.whatsapp_meeting_values(p_org, p_meeting, v_contact, v_lead, v_language) is not null then
        return query select v_wa, 'whatsapp'::text, v_contact, v_lead;
        return;
      end if;
    elsif app.whatsapp_english_gap(p_org, v_contact, v_lead, p_notice) then
      -- review (4), HEB-07 (685) ב: WhatsApp is this English customer's first reachable channel and has no English
      -- template: nothing is chosen (the outcome is no_template and the owners are told by meeting_customer_messages_english)
      return;
    end if;
  end if;
  return query select mt.template_id, mt.channel, mt.contact_id, mt.lead_id
                 from app.meeting_customer_template(p_org, p_contact, p_lead, p_notice) mt;
end;
$$;
revoke all on function app.meeting_customer_choice(uuid, uuid, uuid, text, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The service-only rule: a rule's own trigger, or any earlier rule of the run's chain (the root cause of the run)
-- ----------------------------------------------------------------------------
create or replace function app.automation_service_only_reason(p_auto public.automations) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_chain jsonb;
begin
  if p_auto.trigger_type in ('payment_link_failed', 'payment_link_abandoned') then
    return 'payment_link';
  end if;
  if p_auto.trigger_type in ('recurring_charge_failed', 'recurring_charge_failed_final') then
    return 'recurring_charge';
  end if;
  -- AUT-12: the rule ids that led to this run (set only while a run's steps run, on a retry and a resumed wait too); a rule
  -- of the run's own business only
  v_chain := app.automation_chain_read('app.automation_chain');
  if exists (select 1 from jsonb_array_elements_text(v_chain) x
               join public.automations a on a.organization_id = p_auto.organization_id and a.id = x::uuid
              where a.id <> p_auto.id
                and a.trigger_type in ('payment_link_failed', 'payment_link_abandoned',
                                       'recurring_charge_failed', 'recurring_charge_failed_final')) then
    return 'chain';
  end if;
  return null;
end;
$$;
revoke all on function app.automation_service_only_reason(public.automations) from public, anon, authenticated, service_role;

-- the step warning of each reason (the SMS, email and WhatsApp steps)
create or replace function app.automation_service_only_warning(p_reason text) returns text
language sql immutable
set search_path = ''
as $$
  select case p_reason
    when 'payment_link' then 'a payment link rule sends a service template only'
    when 'recurring_charge' then 'a recurring charge rule sends a service template only'
    when 'chain' then 'a rule started by a payment rule sends a service template only'
  end
$$;
revoke all on function app.automation_service_only_warning(text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The automation step send_whatsapp: one WhatsApp of an approved Cloud template to the record (a deal: its live contact)
-- ----------------------------------------------------------------------------
create or replace function app.automation_send_whatsapp(p_auto public.automations, p_entity text, p_id uuid, p_template uuid)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_auto.organization_id;
  v_phone text;
  v_contact uuid;
  v_lead uuid;
  v_deal uuid;
  v_deleted timestamptz;
  v_tpl public.whatsapp_cloud_templates;
  v_reason text;
  v_zone text;
  v_day_start timestamptz;
  v_record_key text;
  v_vars text[];
  v_presser uuid := auth.uid();
begin
  -- AUT-08 final review: a run with a session takes the person's two send locks up front, always record_email then record_sms
  -- (the SMS and email steps' order), so a WhatsApp step beside them never makes a cycle; the person's WhatsApp lock comes last
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_email:' || v_presser::text, 0));
    perform pg_advisory_xact_lock(hashtextextended('record_sms:' || v_presser::text, 0));
  end if;
  if p_entity not in ('lead', 'contact', 'deal') then
    raise exception 'a WhatsApp goes to a lead, a contact or a deal''s contact';
  end if;
  if not coalesce(app.org_has_feature(v_org, 'whatsapp_inbox'), false) then
    raise exception 'WhatsApp is not in the plan';
  end if;
  if p_template is null then
    raise exception 'the WhatsApp template no longer exists';
  end if;
  if p_entity = 'lead' then
    select l.phone_e164, l.deleted_at into v_phone, v_deleted from public.leads l where l.organization_id = v_org and l.id = p_id;
    v_lead := p_id;
  elsif p_entity = 'contact' then
    select c.phone_e164, c.deleted_at into v_phone, v_deleted from public.contacts c where c.organization_id = v_org and c.id = p_id;
    v_contact := p_id;
  else
    select d.contact_id, d.deleted_at into v_contact, v_deleted from public.deals d where d.organization_id = v_org and d.id = p_id;
    v_deal := p_id;
  end if;
  if not found then
    raise exception 'the record no longer exists';
  end if;
  if v_deleted is not null then
    raise exception 'the record is in the recycle bin';
  end if;
  if p_entity = 'deal' then
    select c.phone_e164 into v_phone from public.contacts c
     where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null;
    if v_contact is null or not found then
      raise exception 'the deal has no contact';
    end if;
  end if;
  if nullif(btrim(coalesce(v_phone, '')), '') is null then
    raise exception 'the record has no phone';
  end if;
  select * into v_tpl from public.whatsapp_cloud_templates t where t.organization_id = v_org and t.id = p_template;
  if v_tpl.id is null then
    raise exception 'the WhatsApp template no longer exists';
  end if;
  if v_tpl.punch_card_kind is not null or v_tpl.automatic_kind is not null then
    raise exception 'the system sends this template itself, not an automation';
  end if;
  if v_tpl.category not in ('utility', 'marketing') then
    raise exception 'this WhatsApp template is not sent by an automation';
  end if;
  if v_tpl.variables > 3 then
    raise exception 'the WhatsApp template has more values than an automation fills';
  end if;
  if v_tpl.status <> 'approved' then
    raise exception 'the WhatsApp template is not approved by Meta';
  end if;
  -- the service-only rule, judged now: the rule's own trigger or the run's chain; the template's CURRENT category is read
  v_reason := app.automation_service_only_reason(p_auto);
  if v_reason is not null and v_tpl.category <> 'utility' then
    return app.automation_service_only_warning(v_reason);
  end if;

  -- one WhatsApp per rule and record a business day (the business's zone), under a lock of the rule and record
  v_record_key := case when p_entity = 'lead' then 'lead_id' when p_entity = 'contact' then 'contact_id' else 'deal_id' end;
  perform pg_advisory_xact_lock(hashtextextended('automation_whatsapp:' || p_auto.id::text || ':' || p_id::text, 0));
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
  v_day_start := ((now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date)::timestamp at time zone coalesce(v_zone, 'Asia/Jerusalem');
  if exists (
    select 1 from app.jobs j
     where j.organization_id = v_org and j.kind = 'message.send' and j.payload ? 'automation_id' and j.created_at >= v_day_start
       and (j.payload ->> 'automation_id') = p_auto.id::text
       and (j.payload ->> 'channel') = 'whatsapp'
       and (j.payload ->> v_record_key) = p_id::text) then
    return 'a WhatsApp was already sent today by this rule';
  end if;
  -- a button press counts in the presser's 60 WhatsApp messages an hour, under the card's own lock of the person
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('whatsapp_send:' || v_presser::text, 0));
    -- review (1): the card's sends and every button press, across every business (app.whatsapp_sent_last_hour)
    if app.whatsapp_sent_last_hour(v_presser) >= app.whatsapp_send_hourly_limit() then
      return 'too many WhatsApp messages this hour by the person who pressed';
    end if;
  end if;
  -- the business's WhatsApp path is closed (no provider asked, no key, no number, a wallet never loaded or cleared): nothing
  -- is queued; the step fails and AUT-06 tries it again later. An empty loaded wallet queues: the job waits for the wallet
  if not app.whatsapp_automatic_ready(v_org, v_tpl.category, false) then
    raise exception 'the business cannot send WhatsApp now';
  end if;
  v_vars := app.whatsapp_automation_values(v_org, v_contact, v_lead, v_deal, v_tpl.variables);
  if v_vars is null then
    raise exception 'the WhatsApp template''s values cannot be filled';
  end if;
  perform app.whatsapp_automatic_enqueue(
    v_org, v_contact, v_lead, v_deal, 'automation', null, v_tpl.id, v_tpl.category, v_vars,
    jsonb_build_object('message_type', case when v_tpl.category = 'utility' then 'requested_document' else 'marketing' end,
                       'automation_id', p_auto.id)
    || case when v_presser is not null then jsonb_build_object('pressed_by_user_id', v_presser) else '{}'::jsonb end);
  return case when coalesce(app.customer_sending_paused(v_org), false) then 'customer sending is paused' end;
end;
$$;
revoke all on function app.automation_send_whatsapp(public.automations, text, uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Saving a rule with a send_whatsapp step (a person's write)
-- ----------------------------------------------------------------------------
create or replace function app.automations_whatsapp_step_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_step jsonb;
  v_tpl record;
begin
  if current_user <> 'authenticated' or not coalesce(app.is_member(new.organization_id), false) then
    return new;
  end if;
  if jsonb_typeof(new.actions) is distinct from 'array'
     or not exists (select 1 from jsonb_array_elements(new.actions) a where a ->> 'type' = 'send_whatsapp') then
    return new;
  end if;
  if not coalesce(app.org_has_feature(new.organization_id, 'whatsapp_inbox'), false) then
    raise exception 'WhatsApp is not in the plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
  end if;
  for v_step in select a from jsonb_array_elements(new.actions) a where a ->> 'type' = 'send_whatsapp' loop
    v_tpl := null;
    if coalesce(v_step ->> 'template_id', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select t.category, t.variables, t.punch_card_kind, t.automatic_kind into v_tpl
        from public.whatsapp_cloud_templates t
       where t.organization_id = new.organization_id and t.id = (v_step ->> 'template_id')::uuid;
    end if;
    if v_tpl is null or v_tpl.category not in ('utility', 'marketing') or v_tpl.variables > 3
       or v_tpl.punch_card_kind is not null or v_tpl.automatic_kind is not null then
      raise exception 'not a WhatsApp template an automation sends' using errcode = 'P0001', hint = 'automation:whatsapp_template';
    end if;
    if new.trigger_type in ('payment_link_failed', 'payment_link_abandoned', 'recurring_charge_failed', 'recurring_charge_failed_final')
       and v_tpl.category <> 'utility' then
      raise exception 'a payment rule sends a service WhatsApp only' using errcode = 'P0001', hint = 'automation:whatsapp_service';
    end if;
  end loop;
  return new;
end;
$$;
-- a trigger function: no role needs execute on it (the trigger runs it whatever the caller's grants)
revoke all on function app.automations_whatsapp_step_check() from public, anon, authenticated, service_role;

create or replace trigger automations_whatsapp_step before insert or update of trigger_type, actions on public.automations
  for each row execute function app.automations_whatsapp_step_check();

-- ----------------------------------------------------------------------------
-- app.automation_send_sms: 021614's body; the service-only rule also judges the run's chain (backlog 19)
-- ----------------------------------------------------------------------------
create or replace function app.automation_send_sms(p_auto public.automations, p_entity text, p_id uuid, p_template uuid)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_auto.organization_id;
  v_phone text;
  v_contact uuid;
  v_deleted timestamptz;
  v_refusal text;
  v_type text;
  v_zone text;
  v_day_start timestamptz;
  v_record_key text;
  v_presser uuid := auth.uid();
begin
  -- AUT-08 final review: a run with a session takes the person's two send locks up front, always record_email then record_sms,
  -- so two button rules with their email and SMS steps in opposite orders never wait on each other (40P01); the later
  -- per-person locks of this function are then re-entrant
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_email:' || v_presser::text, 0));
    perform pg_advisory_xact_lock(hashtextextended('record_sms:' || v_presser::text, 0));
  end if;
  if p_entity not in ('lead', 'contact', 'deal') then
    raise exception 'an SMS goes to a lead, a contact or a deal''s contact';
  end if;
  -- review F1: the plan's sms flag
  if not app.org_has_feature(v_org, 'sms') then
    raise exception 'SMS is not in the plan';
  end if;
  if p_template is null then
    raise exception 'the SMS template no longer exists';
  end if;
  if p_entity = 'lead' then
    select l.phone_e164, l.deleted_at into v_phone, v_deleted from public.leads l where l.organization_id = v_org and l.id = p_id;
  elsif p_entity = 'contact' then
    select c.phone_e164, c.deleted_at into v_phone, v_deleted from public.contacts c where c.organization_id = v_org and c.id = p_id;
    v_contact := p_id;
  else
    select d.contact_id, d.deleted_at into v_contact, v_deleted from public.deals d where d.organization_id = v_org and d.id = p_id;
  end if;
  if not found then
    raise exception 'the record no longer exists';
  end if;
  if v_deleted is not null then
    raise exception 'the record is in the recycle bin';
  end if;
  if p_entity = 'deal' then
    select c.phone_e164 into v_phone from public.contacts c
     where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null;
    if v_contact is null or not found then
      raise exception 'the deal has no contact';
    end if;
  end if;
  if nullif(btrim(v_phone), '') is null then
    raise exception 'the record has no phone';
  end if;
  -- p_person: a run with a session (a button press, an admin's test run) judges collection by that person's right
  v_refusal := app.record_sms_template_refusal(v_org, p_template, auth.uid() is not null);
  if v_refusal = 'template' then
    raise exception 'the SMS template no longer exists';
  elsif v_refusal = 'channel' then
    raise exception 'the template is not an SMS template';
  elsif v_refusal = 'feature:sms' then
    raise exception 'SMS is not in the plan';
  elsif v_refusal = 'type' then
    raise exception 'this message type is not sent by an automation';
  elsif v_refusal = 'notice_template' then
    -- SGN-03 review M1
    raise exception 'the system sends this template itself, not an automation';
  elsif v_refusal = 'collection' then
    raise exception 'collection messages need the payments right of the person who pressed';
  elsif v_refusal like 'feature:%' then
    raise exception 'collection messages are not in the plan';
  elsif v_refusal = 'not_sendable:inactive' then
    raise exception 'the SMS template is off';
  elsif v_refusal = 'unfillable_field' then
    -- EML-02 (15 November 2026): a field an automation's message does not fill (app.card_message_fields())
    raise exception 'the template holds a field an automation cannot fill';
  elsif v_refusal = 'business_details' then
    -- EML-02 (owner, 15 November 2026): a marketing message's envelope needs the business's address and phone
    raise exception 'the business address or phone is missing for a marketing message';
  elsif v_refusal is not null then
    raise exception 'the SMS template cannot be sent';
  end if;
  select t.message_type into v_type from public.message_templates t where t.organization_id = v_org and t.id = p_template;
  -- LNK-05 (owner (416) א), judged at send time: a payment link rule sends a service template only; the template's CURRENT
  -- type is read, so a template switched to marketing after the rule was saved sends nothing (a step warning)
  -- (836) ד: a recurring charge rule likewise sends a service template only (the template's CURRENT type)
  -- (821) א, backlog 19: the rule's own trigger, or an earlier rule of the run's chain with such a trigger (the run's root
  -- cause); app.automation_service_only_reason / _warning keep the two own-trigger warnings as they were
  if app.automation_service_only_reason(p_auto) is not null
     and v_type is distinct from 'requested_document' and v_type is distinct from 'collection' then
    return app.automation_service_only_warning(app.automation_service_only_reason(p_auto));
  end if;

  -- review F4: one SMS per rule and record a business day (the business's zone), under a lock of the rule and record
  v_record_key := case when p_entity = 'lead' then 'lead_id' when p_entity = 'contact' then 'contact_id' else 'deal_id' end;
  perform pg_advisory_xact_lock(hashtextextended('automation_sms:' || p_auto.id::text || ':' || p_id::text, 0));
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
  v_day_start := ((now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date)::timestamp at time zone coalesce(v_zone, 'Asia/Jerusalem');
  if exists (
    select 1 from app.jobs j
     where j.organization_id = v_org and j.kind = 'message.send' and j.payload ? 'automation_id' and j.created_at >= v_day_start
       and (j.payload ->> 'automation_id') = p_auto.id::text
       -- AUT-08: only this rule's SMS (its email of the same record is counted by app.automation_send_email)
       and (j.payload ->> 'channel') = 'sms'
       and (j.payload ->> v_record_key) = p_id::text) then
    return 'an SMS was already sent today by this rule';
  end if;
  -- review (7): a run with a session (a button press, an admin's test run) counts in that person's 30 an hour
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_sms:' || v_presser::text, 0));
    if app.record_sms_sent_last_hour(v_presser) >= app.record_sms_hourly_limit() then
      return 'too many SMS this hour by the person who pressed';
    end if;
  end if;

  -- SMS-06 follow-up (item 3): no SMS balance was ever loaded, or it was cleared: the channel is off, so nothing is queued
  -- (it would only wait 24 hours and be cancelled); judged after every other refusal and warning of the step, as the card's
  -- send (public.record_sms_send) does; the step fails and AUT-06 tries it again later
  if not app.sms_channel_open(v_org) then
    raise exception 'the business has no SMS balance';
  end if;
  perform app.enqueue_job(v_org, 'message.send',
    jsonb_build_object('channel', 'sms', 'message_type', v_type, 'template_id', p_template, 'automation_id', p_auto.id)
      || case when v_presser is not null then jsonb_build_object('pressed_by_user_id', v_presser) else '{}'::jsonb end
      || case when p_entity = 'lead' then jsonb_build_object('lead_id', p_id) else jsonb_build_object('contact_id', v_contact) end
      || case when p_entity = 'deal' then jsonb_build_object('deal_id', p_id) else '{}'::jsonb end,
    null);
  return case when coalesce(app.customer_sending_paused(v_org), false) then 'customer sending is paused' end;
end;
$$;

-- ----------------------------------------------------------------------------
-- app.automation_send_email: 021614's body; the service-only rule also judges the run's chain (backlog 19)
-- ----------------------------------------------------------------------------
create or replace function app.automation_send_email(p_auto public.automations, p_entity text, p_id uuid, p_template uuid)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_auto.organization_id;
  v_email text;
  v_contact uuid;
  v_deleted timestamptz;
  v_c_owner uuid;
  v_c_team uuid;
  v_refusal text;
  v_type text;
  v_zone text;
  v_day_start timestamptz;
  v_record_key text;
  v_presser uuid := auth.uid();
begin
  -- AUT-08 final review: a run with a session takes the person's two send locks up front, always record_email then record_sms,
  -- so two button rules with their email and SMS steps in opposite orders never wait on each other (40P01); the later
  -- per-person locks of this function are then re-entrant
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_email:' || v_presser::text, 0));
    perform pg_advisory_xact_lock(hashtextextended('record_sms:' || v_presser::text, 0));
  end if;
  if p_entity not in ('lead', 'contact', 'deal') then
    raise exception 'an email goes to a lead, a contact or a deal''s contact';
  end if;
  if p_template is null then
    raise exception 'the email template no longer exists';
  end if;
  if p_entity = 'lead' then
    select l.email, l.deleted_at into v_email, v_deleted from public.leads l where l.organization_id = v_org and l.id = p_id;
  elsif p_entity = 'contact' then
    select c.email, c.deleted_at into v_email, v_deleted from public.contacts c where c.organization_id = v_org and c.id = p_id;
    v_contact := p_id;
  else
    select d.contact_id, d.deleted_at into v_contact, v_deleted from public.deals d where d.organization_id = v_org and d.id = p_id;
  end if;
  if not found then
    raise exception 'the record no longer exists';
  end if;
  if v_deleted is not null then
    raise exception 'the record is in the recycle bin';
  end if;
  if p_entity = 'deal' then
    select c.email, c.owner_id, c.team_id into v_email, v_c_owner, v_c_team from public.contacts c
     where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null;
    if v_contact is null or not found then
      raise exception 'the deal has no contact';
    end if;
    -- EML-02: with a session the deal's contact must be readable by that person
    if v_presser is not null and not app.record_email_readable(v_org, 'contact', v_contact, v_c_owner, v_c_team) then
      raise exception 'the deal has no contact';
    end if;
  end if;
  if v_email is null or btrim(v_email) !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    raise exception 'the record has no email';
  end if;
  -- p_person: a run with a session (a button press, an admin's test run) judges collection by that person's right
  v_refusal := app.record_email_template_refusal(v_org, p_template, v_presser is not null);
  if v_refusal = 'template' then
    raise exception 'the email template no longer exists';
  elsif v_refusal = 'channel' then
    raise exception 'the template is not an email template';
  elsif v_refusal = 'type' then
    raise exception 'this message type is not sent by an automation';
  elsif v_refusal = 'notice_template' then
    raise exception 'the system sends this template itself, not an automation';
  elsif v_refusal = 'collection' then
    raise exception 'collection messages need the payments right of the person who pressed';
  elsif v_refusal like 'feature:%' then
    raise exception 'collection messages are not in the plan';
  elsif v_refusal = 'not_sendable:inactive' then
    raise exception 'the email template is off';
  elsif v_refusal = 'unfillable_field' then
    -- EML-02 (15 November 2026): a field an automation's message does not fill (app.card_message_fields())
    raise exception 'the template holds a field an automation cannot fill';
  elsif v_refusal = 'business_details' then
    -- EML-02 (owner, 15 November 2026): a marketing message's envelope needs the business's address and phone
    raise exception 'the business address or phone is missing for a marketing message';
  elsif v_refusal is not null then
    raise exception 'the email template cannot be sent';
  end if;
  select t.message_type into v_type from public.message_templates t where t.organization_id = v_org and t.id = p_template;
  -- LNK-05 (owner (416) א), judged at send time: a payment link rule sends a service template only; the template's CURRENT
  -- type is read, so a template switched to marketing after the rule was saved sends nothing (a step warning)
  -- (836) ד: a recurring charge rule likewise sends a service template only (the template's CURRENT type)
  -- (821) א, backlog 19: the rule's own trigger, or an earlier rule of the run's chain with such a trigger (the run's root
  -- cause); app.automation_service_only_reason / _warning keep the two own-trigger warnings as they were
  if app.automation_service_only_reason(p_auto) is not null
     and v_type is distinct from 'requested_document' and v_type is distinct from 'collection' then
    return app.automation_service_only_warning(app.automation_service_only_reason(p_auto));
  end if;

  -- one email per rule and record a business day (the business's zone), under a lock of the rule and record
  v_record_key := case when p_entity = 'lead' then 'lead_id' when p_entity = 'contact' then 'contact_id' else 'deal_id' end;
  perform pg_advisory_xact_lock(hashtextextended('automation_email:' || p_auto.id::text || ':' || p_id::text, 0));
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
  v_day_start := ((now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date)::timestamp at time zone coalesce(v_zone, 'Asia/Jerusalem');
  if exists (
    select 1 from app.jobs j
     where j.organization_id = v_org and j.kind = 'message.send' and j.payload ? 'automation_id' and j.created_at >= v_day_start
       and (j.payload ->> 'channel') = 'email'
       and (j.payload ->> 'automation_id') = p_auto.id::text
       and (j.payload ->> v_record_key) = p_id::text) then
    return 'an email was already sent today by this rule';
  end if;
  -- a run with a session counts in that person's 30 emails an hour (the card's lock, so the two cannot pass it together)
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_email:' || v_presser::text, 0));
    if app.automation_email_sent_last_hour(v_presser) >= app.record_email_hourly_limit() then
      return 'too many emails this hour by the person who pressed';
    end if;
  end if;

  perform app.enqueue_job(v_org, 'message.send',
    jsonb_build_object('channel', 'email', 'message_type', v_type, 'template_id', p_template, 'automation_id', p_auto.id)
      || case when v_presser is not null then jsonb_build_object('pressed_by_user_id', v_presser) else '{}'::jsonb end
      || case when p_entity = 'lead' then jsonb_build_object('lead_id', p_id) else jsonb_build_object('contact_id', v_contact) end
      || case when p_entity = 'deal' then jsonb_build_object('deal_id', p_id) else '{}'::jsonb end,
    null);
  return case when coalesce(app.customer_sending_paused(v_org), false) then 'customer sending is paused' end;
end;
$$;

-- ----------------------------------------------------------------------------
-- The engine: 021520's body plus the send_whatsapp branch
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.run_automation_actions(p_auto automations, p_entity text, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_org uuid := p_auto.organization_id;
  v_table text := app.automation_table(p_entity);
  v_record jsonb;
  v_action jsonb;
  v_type text;
  v_steps jsonb := '[]'::jsonb;
  v_name text;
  v_title text;
  v_user uuid;
  v_id uuid;
  v_due timestamptz;
  v_task_type text;
  v_count integer;
  v_kind public.lead_status_kind;
  v_reason text;
  v_warning text;
  v_warning_name text;
  v_kept uuid;
  v_zone text;
  v_local timestamp;
  -- CAP-08: a distribution rule that names one person
  v_rule_user uuid;
  -- CAP-08 review: the team the route chose (a rule's team or the step's) and the owner before the step
  v_route_team uuid;
  v_prev_owner uuid;
  v_set_owner uuid;
  -- AUT-01: the field a set_field step writes
  v_field text;
  v_key text;
  v_value jsonb;
  v_def uuid;
  v_field_type text;
  v_options jsonb;
  v_read_only boolean;
  v_unique boolean;
  -- AUT-01 part B: a relative date
  v_relative boolean;
  v_date date;
  -- AUT-02: a create_deal step
  v_pipeline uuid;
  v_stage uuid;
  v_amount bigint;
  v_contact uuid;
  v_company uuid;
  v_hint text;
  v_note_lead uuid;
  v_note_deal uuid;
  -- DEAL-08 follow-up: a create_deal step that follows its source deal
  v_source public.deals;
  v_line public.deal_lines;
  v_skipped integer;
  v_claims text;
  v_claim_sub text;
  -- AUT-02 (rest): a create_quote step
  v_template public.quote_templates;
  v_tline public.quote_template_lines;
  v_day date;
  v_mode boolean;
  v_rate integer;
  v_list uuid;
  v_contact_list uuid;
  v_contact_co uuid;
  v_price bigint;
  v_p_price bigint;
  v_p_incl boolean;
  v_p_kind text;
  v_tier_price bigint;
  v_tier_bp integer;
  v_tier_incl boolean;
  v_source_kind text;
  v_list_used uuid;
  v_pos integer;
  -- AUT-02 follow-up: every warning of a create_quote step (the first is also 'warning')
  v_warnings text[];
begin
  for v_action in select * from jsonb_array_elements(p_auto.actions) loop
    v_type := v_action ->> 'type';
    v_record := app.automation_record(p_entity, v_org, p_id);
    v_name := app.automation_display_name(v_record);
    v_warning_name := null;
    begin
      if v_record is null then
        raise exception 'the record no longer exists';
      end if;

      if v_type = 'create_task' then
        v_title := left(replace(coalesce(nullif(btrim(v_action ->> 'title'), ''), 'משימה'), '{{name}}', v_name), 300);
        v_due := null;
        v_warning := null;
        -- HEB-03: due in N business days (0..60), at the current local time of day
        if v_action ? 'due_in_business_days' then
          if jsonb_typeof(v_action -> 'due_in_business_days') = 'number'
             and (v_action ->> 'due_in_business_days')::numeric between 0 and 60
             and (v_action ->> 'due_in_business_days')::numeric = trunc((v_action ->> 'due_in_business_days')::numeric) then
            select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
            v_zone := coalesce(v_zone, 'Asia/Jerusalem');
            v_local := now() at time zone v_zone;
            v_due := (app.add_business_days(v_org, v_local::date, (v_action ->> 'due_in_business_days')::numeric::int) + v_local::time)
                     at time zone v_zone;
          else
            v_warning := 'the business-day offset is invalid';
          end if;
        end if;
        if v_due is null and (v_action ? 'due_in_minutes' or v_action ? 'due_in_days') then
          v_due := now()
            + make_interval(mins => coalesce((v_action ->> 'due_in_minutes')::int, 0))
            + make_interval(days => coalesce((v_action ->> 'due_in_days')::int, 0));
        end if;
        v_user := case when v_action ->> 'assign' = 'user'
                       then app.automation_member(v_org, (v_action ->> 'user_id')::uuid)
                       else app.automation_member(v_org, (v_record ->> 'owner_id')::uuid) end;
        v_task_type := case when v_action ->> 'task_type' in ('todo', 'call', 'meeting', 'follow_up')
                            then v_action ->> 'task_type' else 'todo' end;
        insert into public.tasks (organization_id, title, task_type, due_at, owner_id, lead_id, contact_id, company_id, deal_id)
        values (
          v_org, v_title, v_task_type, v_due, v_user,
          case when p_entity = 'lead' then p_id when p_entity = 'task' then (v_record ->> 'lead_id')::uuid end,
          case when p_entity = 'contact' then p_id when p_entity in ('task', 'deal') then (v_record ->> 'contact_id')::uuid end,
          case when p_entity = 'company' then p_id when p_entity = 'task' then (v_record ->> 'company_id')::uuid end,
          case when p_entity = 'deal' then p_id when p_entity = 'task' then (v_record ->> 'deal_id')::uuid end);

      elsif v_type = 'notify' then
        v_title := left(replace(coalesce(nullif(btrim(v_action ->> 'title'), ''), 'עדכון מאוטומציה'), '{{name}}', v_name), 200);
        if v_action ->> 'to' = 'admins' then
          insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id)
          select v_org, m.user_id, 'automation', v_title, p_entity, p_id
            from public.memberships m
           where m.organization_id = v_org and m.status = 'active' and m.role in ('owner', 'admin');
          get diagnostics v_count = row_count;
        else
          v_user := case when v_action ->> 'to' = 'user'
                         then app.automation_member(v_org, (v_action ->> 'user_id')::uuid)
                         else app.automation_member(v_org, (v_record ->> 'owner_id')::uuid) end;
          v_count := 0;
          if v_user is not null then
            insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id)
            values (v_org, v_user, 'automation', v_title, p_entity, p_id);
            v_count := 1;
          end if;
        end if;
        if v_count = 0 then
          raise exception 'nobody to notify';
        end if;

      elsif v_type = 'assign_owner' then
        v_warning := null;
        if v_action ->> 'mode' = 'round_robin' then
          if (v_action ->> 'team_id') is not null and not exists (
            select 1 from public.teams t where t.organization_id = v_org and t.id = (v_action ->> 'team_id')::uuid) then
            raise exception 'the team no longer exists';
          end if;
          v_rule_user := null;
          if p_entity = 'lead' then
            -- CAP-08: the rules (source, requested product, language, list field; a team or one
            -- person), then the pick
            select p.owner_id, p.rule_user, p.team_id into v_user, v_rule_user, v_route_team
              from app.lead_distribution_route(v_org, (v_action ->> 'team_id')::uuid, now(),
                                               app.lead_routing_context(v_org, p_id), '{}'::uuid[]) p;
          else
            v_user := app.next_lead_owner(v_org, (v_action ->> 'team_id')::uuid);
          end if;
          if v_rule_user is not null then
            -- a rule's person: the HEB-08 rule of a fixed person, as the "assign to a person" step
            -- the lead's team: the rule's person's by app.default_team()'s rule, else as it is
            v_id := app.member_default_team(v_org, v_rule_user);
            v_prev_owner := (v_record ->> 'owner_id')::uuid;
            v_set_owner := app.assign_lead_owner_auto(v_org, p_id, v_rule_user, coalesce(v_id, (v_record ->> 'team_id')::uuid));
            if v_set_owner is null then
              v_kept := null;
              select l.owner_id into v_kept from public.leads l where l.organization_id = v_org and l.id = p_id;
              if v_kept is not null then
                v_warning := 'the requested owner is away, the lead stays with its owner';
                v_warning_name := left(app.follow_person_name(v_kept), 200);
              else
                v_warning := 'the owner is away, the lead has no owner';
              end if;
            end if;
            -- set after the owner change (which applies default_team to the new owner, a deputy too),
            -- so the team is the person's whoever took the lead; only when the owner changed to the
            -- person or their deputy, or the lead had no owner before (review: a lead that stays with
            -- the owner it has keeps its team too)
            if v_id is not null
               and (v_prev_owner is null or (v_set_owner is not null and v_set_owner is distinct from v_prev_owner)) then
              update public.leads set team_id = v_id
               where organization_id = v_org and id = p_id and team_id is distinct from v_id;
            end if;
            v_user := null;
          elsif v_user is null then
            raise exception 'nobody is available';
          elsif p_entity = 'lead' then
            -- CAP-08 review: as intake does, the lead takes the team the route chose (a rule's team,
            -- else the step's), in the same statement as the owner, so default_team leaves it; no team
            -- chosen (the step names the whole business): the owner's default team, as before
            update public.leads
               set owner_id = v_user, team_id = coalesce(v_route_team, team_id)
             where organization_id = v_org and id = p_id;
            v_user := null;
          end if;
        else
          v_user := app.automation_member(v_org, (v_action ->> 'user_id')::uuid);
          if v_user is null then
            raise exception 'the user is not an active member';
          end if;
          -- HEB-08: a lead goes through the one rule for automatic assignment of a fixed
          -- person (present: them; away: their deputy; away with none: no owner, and back to
          -- them on their return)
          if p_entity = 'lead' then
            v_warning := null;
            if app.assign_lead_owner_auto(v_org, p_id, v_user, (v_record ->> 'team_id')::uuid) is null then
              -- the lead keeps the owner it has (owner, 14 October 2026): say who it stays with
              v_kept := null;
              select l.owner_id into v_kept from public.leads l where l.organization_id = v_org and l.id = p_id;
              if v_kept is not null then
                v_warning := 'the requested owner is away, the lead stays with its owner';
                v_warning_name := left(app.follow_person_name(v_kept), 200);
              else
                v_warning := 'the owner is away, the lead has no owner';
              end if;
            end if;
            -- assigned (or left unowned) above
            v_user := null;
          end if;
        end if;
        if v_user is not null then
          execute format('update public.%I set owner_id = $1 where organization_id = $2 and id = $3', v_table)
            using v_user, v_org, p_id;
        end if;

      elsif v_type = 'add_tag' then
        if p_entity = 'task' then
          raise exception 'tasks have no tags';
        end if;
        select t.id into v_id from public.tags t where t.organization_id = v_org and t.id = (v_action ->> 'tag_id')::uuid;
        if v_id is null then
          raise exception 'the tag no longer exists';
        end if;
        execute format(
          'update public.%I set tag_ids = case when $1 = any (tag_ids) then tag_ids else array_append(tag_ids, $1) end
            where organization_id = $2 and id = $3', v_table)
          using v_id, v_org, p_id;

      elsif v_type = 'set_lead_status' then
        if p_entity <> 'lead' then
          raise exception 'only for leads';
        end if;
        select s.id, s.kind into v_id, v_kind from public.lead_statuses s
         where s.organization_id = v_org and s.id = (v_action ->> 'status_id')::uuid and s.kind <> 'converted';
        if v_id is null then
          raise exception 'the status no longer exists';
        end if;
        v_warning := null;
        if v_kind = 'disqualified' then
          -- the reason is kept by id and read by name now, so a renamed reason still works;
          -- only an active reason of this organization counts (a hidden, deleted or foreign id does not)
          v_reason := null;
          -- absent, null, empty or blank: no reason was set (an old rule); anything else is looked up
          if nullif(btrim(v_action ->> 'reason_id'), '') is null then
            v_warning := 'no reason is set';
          else
            select r.name into v_reason from public.disqualify_reasons r
             where r.organization_id = v_org and r.is_active
               and r.id::text = (v_action ->> 'reason_id');
            if v_reason is null then
              v_warning := 'the reason no longer exists';
            end if;
          end if;
          -- status and reason in one update: leads_disqualify_reason keeps a reason a server write sets
          -- together with the move, and clears the old one when none is given
          if v_reason is not null then
            update public.leads set status_id = v_id, disqualify_reason = v_reason where organization_id = v_org and id = p_id;
          else
            update public.leads set status_id = v_id where organization_id = v_org and id = p_id;
          end if;
        else
          update public.leads set status_id = v_id where organization_id = v_org and id = p_id;
        end if;

      elsif v_type = 'move_deal_stage' then
        if p_entity <> 'deal' then
          raise exception 'only for deals';
        end if;
        select s.id into v_id from public.stages s
         where s.organization_id = v_org and s.id = (v_action ->> 'stage_id')::uuid
           and s.pipeline_id = (v_record ->> 'pipeline_id')::uuid;
        if v_id is null then
          raise exception 'the stage is not in this deal''s pipeline';
        end if;
        update public.deals set stage_id = v_id where organization_id = v_org and id = p_id;

      elsif v_type = 'set_field' then
        -- AUT-01: one field of the record: a custom field ("cf:<key>", any type, checked as a person's
        -- write is) or a built-in field (source_id on leads, contacts and deals; task_type on tasks; part B, owner
        -- 18 October 2026: preferred_channel and preferred_locale on leads and contacts, expected_close_date on deals;
        -- never a name or a phone: an automation does not rewrite identity).
        -- An absent or null value clears the field (task_type cannot be empty).
        -- Part B: a date field (expected_close_date, a date or datetime custom field) may take a relative date
        -- {"relative": {"days": 0..365, "unit": "calendar" | "business"}}, worked out when the step runs (an AUT-06 retry
        -- works it out again at its own time) from today in the business's zone (business days by app.add_business_days;
        -- 0 = today, or the next working day). An invalid one leaves the field as it is: the step is ok with a warning.
        v_warning := null;
        v_field := v_action ->> 'field';
        v_value := case when jsonb_typeof(v_action -> 'value') is distinct from 'null' then v_action -> 'value' end;
        v_relative := jsonb_typeof(v_value) = 'object' and v_value ? 'relative';
        if v_field like 'cf:%' then
          if p_entity not in ('lead', 'contact', 'company', 'deal') then
            raise exception 'the field does not fit this record';
          end if;
          v_key := substr(v_field, 4);
          v_def := null;
          select f.id, f.field_type, f.options, f.is_read_only, f.is_unique
            into v_def, v_field_type, v_options, v_read_only, v_unique
            from public.field_definitions f
           where f.organization_id = v_org and f.object_type = p_entity and f.key = v_key and f.is_active;
          if v_def is null then
            raise exception 'the field no longer exists';
          end if;
          -- part B: a relative date becomes the field's own value (a datetime keeps the current local time, to the minute)
          if v_relative then
            if v_field_type not in ('date', 'datetime') then
              raise exception 'the value does not fit the field';
            end if;
            v_date := app.automation_relative_date(v_org, v_value -> 'relative');
            if v_date is null then
              v_warning := 'the relative date is invalid';
            elsif v_field_type = 'date' then
              v_value := to_jsonb(to_char(v_date, 'YYYY-MM-DD'));
            else
              select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
              v_zone := coalesce(v_zone, 'Asia/Jerusalem');
              v_local := date_trunc('minute', now() at time zone v_zone);
              v_value := to_jsonb(to_char(((v_date + v_local::time) at time zone v_zone) at time zone 'UTC',
                                          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
            end if;
          end if;
          if v_warning is null then
          if not app.custom_value_ok(v_field_type, v_options, v_value) then
            raise exception 'the value does not fit the field';
          end if;
          -- a "user" field holds a member of the record's organization (as app.check_custom_fields)
          if v_field_type = 'user' and v_value is not null and not exists (
            select 1 from public.memberships m
             where m.organization_id = v_org and m.user_id = (v_value #>> '{}')::uuid) then
            raise exception 'the value does not fit the field';
          end if;
          -- FLD-07: a filled read-only value stays (an empty one may be filled once)
          if v_read_only and not app.custom_value_empty(v_record -> 'custom_fields' -> v_key)
             and (v_record -> 'custom_fields' -> v_key) is distinct from v_value then
            raise exception 'the field is read-only';
          end if;
          -- FLD-07: a unique field is judged now, inside this step, as intake_submit does, so a taken
          -- value fails the step instead of the whole run at commit
          begin
            if v_unique then
              set constraints app.custom_unique_values_value immediate;
            end if;
            execute format(
              'update public.%I
                  set custom_fields = case when $1 is null then coalesce(custom_fields, ''{}''::jsonb) - $2
                                           else coalesce(custom_fields, ''{}''::jsonb) || jsonb_build_object($2, $1) end
                where organization_id = $3 and id = $4', v_table)
              using v_value, v_key, v_org, p_id;
            if v_unique then
              set constraints app.custom_unique_values_value deferred;
            end if;
          exception when unique_violation then
            -- (the rollback of this block restores the mode too; said again for clarity)
            set constraints app.custom_unique_values_value deferred;
            raise exception 'the value is already on another record';
          end;
          end if;
        elsif v_field = 'source_id' then
          if p_entity not in ('lead', 'contact', 'deal') then
            raise exception 'the field does not fit this record';
          end if;
          v_id := null;
          if v_value is not null then
            select s.id into v_id from public.lead_sources s
             where s.organization_id = v_org and s.id::text = (v_value #>> '{}') and s.is_active;
            if v_id is null then
              raise exception 'the source no longer exists';
            end if;
          end if;
          -- SEG-02 / DQL-04 (owner, 26 October 2026, answer 3): on a lead or a contact an automation only fills an empty
          -- first source (source, campaign and UTM all empty); otherwise the step is ok with a warning and nothing changes
          if (p_entity = 'lead' and exists (
                select 1 from public.leads l
                 where l.organization_id = v_org and l.id = p_id and not app.first_source_empty(l.source_id, l.campaign, l.utm)))
             or (p_entity = 'contact' and exists (
                select 1 from public.contacts c
                 where c.organization_id = v_org and c.id = p_id and not app.first_source_empty(c.source_id, c.campaign, c.utm))) then
            v_warning := 'the first source is already set';
          else
            execute format('update public.%I set source_id = $1 where organization_id = $2 and id = $3', v_table)
              using v_id, v_org, p_id;
          end if;
        elsif v_field = 'task_type' then
          if p_entity not in ('task') then
            raise exception 'the field does not fit this record';
          end if;
          if v_value is null or (v_value #>> '{}') not in ('todo', 'call', 'meeting', 'follow_up') then
            raise exception 'the value does not fit the field';
          end if;
          update public.tasks set task_type = (v_value #>> '{}') where organization_id = v_org and id = p_id;
        elsif v_field = 'preferred_channel' then
          if p_entity not in ('lead', 'contact') then
            raise exception 'the field does not fit this record';
          end if;
          -- the CON-10 list (contacts_preferred_channel_check, leads_preferred_channel_check; CONTACT_CHANNELS)
          if v_value is not null and (jsonb_typeof(v_value) <> 'string'
             or (v_value #>> '{}') <> all (array['phone', 'whatsapp', 'email', 'sms'])) then
            raise exception 'the value does not fit the field';
          end if;
          -- the source (owner, 26 October 2026): a record that has one keeps it (option ג: form stays form, manual stays
          -- manual); a new channel on a record with no source makes it 'form' (answer ב), so a later public form may replace
          -- it; writing the channel the record already has changes nothing; clearing clears it (app.preferred_channel_source
          -- leaves a server write's source as given, empties it with the channel). The right-hand side reads the old row.
          execute format(
            'update public.%I set preferred_channel = $1,'
            ' preferred_channel_source = case when $1 is not null and preferred_channel_source is null'
            ' and preferred_channel is distinct from $1 then ''form'' else preferred_channel_source end'
            ' where organization_id = $2 and id = $3', v_table)
            using v_value #>> '{}', v_org, p_id;
        elsif v_field = 'preferred_locale' then
          if p_entity not in ('lead', 'contact') then
            raise exception 'the field does not fit this record';
          end if;
          -- the CON-10 list (contacts_preferred_locale_check, leads_preferred_locale_check; CONTACT_LOCALES)
          if v_value is not null and (jsonb_typeof(v_value) <> 'string'
             or (v_value #>> '{}') <> all (array['he', 'ar', 'en', 'ru', 'am', 'fr', 'es'])) then
            raise exception 'the value does not fit the field';
          end if;
          execute format('update public.%I set preferred_locale = $1 where organization_id = $2 and id = $3', v_table)
            using v_value #>> '{}', v_org, p_id;
        elsif v_field = 'expected_close_date' then
          if p_entity not in ('deal') then
            raise exception 'the field does not fit this record';
          end if;
          v_date := null;
          if v_relative then
            v_date := app.automation_relative_date(v_org, v_value -> 'relative');
            if v_date is null then
              v_warning := 'the relative date is invalid';
            end if;
          elsif v_value is not null then
            if jsonb_typeof(v_value) <> 'string' or not app.custom_value_ok('date', '[]'::jsonb, v_value) then
              raise exception 'the value does not fit the field';
            end if;
            v_date := (v_value #>> '{}')::date;
          end if;
          if v_warning is null then
            update public.deals set expected_close_date = v_date where organization_id = v_org and id = p_id;
          end if;
        else
          raise exception 'the field does not fit this record';
        end if;

      elsif v_type = 'create_deal' then
        -- AUT-02: a new deal for the record's customer. A contact gives itself and its company, a company itself, a
        -- deal or a task its contact and company (a link to a record in the recycle bin is left out). A lead becomes
        -- a deal by conversion, not here. A deal made from a deal names it as the previous deal (DEAL-11).
        v_warning := null;
        if p_entity not in ('contact', 'company', 'deal', 'task') then
          raise exception 'a lead becomes a deal by conversion';
        end if;
        v_pipeline := null;
        v_stage := null;
        v_source := null;
        if p_entity = 'deal' then
          select d.* into v_source from public.deals d where d.organization_id = v_org and d.id = p_id;
        end if;
        -- DEAL-08 follow-up: "pipeline": "source" = the triggering deal's sales process, in its first open stage; when the
        -- trigger is not a deal, or that process is gone or has no open stage, the step's own pipeline_id rule below
        if v_action ->> 'pipeline' = 'source' and v_source.id is not null then
          select s.pipeline_id, s.id into v_pipeline, v_stage
            from public.stages s
            join public.pipelines p on p.organization_id = s.organization_id and p.id = s.pipeline_id
           where s.organization_id = v_org and s.pipeline_id = v_source.pipeline_id and s.kind = 'open' and p.deleted_at is null
           order by s.position, s.created_at, s.id
           limit 1;
        end if;
        if v_pipeline is null then
        select p.id into v_pipeline from public.pipelines p
         where p.organization_id = v_org and p.id::text = (v_action ->> 'pipeline_id') and p.deleted_at is null;
        if v_pipeline is null then
          raise exception 'the pipeline no longer exists';
        end if;
        v_stage := null;
        if nullif(btrim(v_action ->> 'stage_id'), '') is not null then
          select s.id into v_stage from public.stages s
           where s.organization_id = v_org and s.pipeline_id = v_pipeline and s.id::text = (v_action ->> 'stage_id')
             and s.kind = 'open';
          if v_stage is null then
            raise exception 'the stage is not an open stage of the pipeline';
          end if;
        else
          -- no stage chosen: the pipeline's first open stage
          select s.id into v_stage from public.stages s
           where s.organization_id = v_org and s.pipeline_id = v_pipeline and s.kind = 'open'
           order by s.position, s.created_at, s.id
           limit 1;
          if v_stage is null then
            raise exception 'the pipeline has no open stage';
          end if;
        end if;
        end if;
        -- the value in agorot: a whole number from 0 to 100,000,000,000 (a billion shekels); absent or null = empty
        v_amount := 0;
        if jsonb_typeof(v_action -> 'amount_agorot') is not null and jsonb_typeof(v_action -> 'amount_agorot') <> 'null' then
          if jsonb_typeof(v_action -> 'amount_agorot') <> 'number'
             or (v_action ->> 'amount_agorot')::numeric < 0
             or (v_action ->> 'amount_agorot')::numeric > 100000000000
             or (v_action ->> 'amount_agorot')::numeric <> trunc((v_action ->> 'amount_agorot')::numeric) then
            raise exception 'the amount is invalid';
          end if;
          v_amount := (v_action ->> 'amount_agorot')::numeric::bigint;
        end if;
        v_title := left(btrim(replace(coalesce(nullif(btrim(v_action ->> 'name'), ''), 'עסקה: {{name}}'), '{{name}}', v_name)), 200);
        if v_title = '' then
          v_title := 'עסקה';
        end if;
        if v_action ->> 'assign' = 'user' then
          v_user := app.automation_member(v_org, (v_action ->> 'user_id')::uuid);
          if v_user is null then
            raise exception 'the user is not an active member';
          end if;
        else
          v_user := app.automation_member(v_org, (v_record ->> 'owner_id')::uuid);
        end if;
        v_contact := case when p_entity = 'contact' then p_id
                          when p_entity in ('deal', 'task') then (v_record ->> 'contact_id')::uuid end;
        v_company := case when p_entity = 'company' then p_id else (v_record ->> 'company_id')::uuid end;
        if v_contact is not null and not exists (
          select 1 from public.contacts c where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null) then
          v_contact := null;
        end if;
        if v_company is not null and not exists (
          select 1 from public.companies c where c.organization_id = v_org and c.id = v_company and c.deleted_at is null) then
          v_company := null;
        end if;
        -- DEAL-08 follow-up: "copy_from_source": true (deal triggers only) copies the source deal's recurring revenue. A
        -- recurring amount that followed the source's lines is left empty, so the copied lines fill it again (DLI-03);
        -- a typed one is copied as typed. The value follows the lines unless the step names an amount.
        if not (coalesce(v_action -> 'copy_from_source', 'false'::jsonb) = 'true'::jsonb and v_source.id is not null) then
          v_source := null;
        end if;
        begin
          insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, owner_id, contact_id, company_id,
                                    previous_deal_id, billing_kind, recurring_amount_agorot, recurring_start_date, renewal_date)
          values (v_org, v_title, v_pipeline, v_stage, v_amount, v_user, v_contact, v_company,
                  case when p_entity = 'deal' then p_id end,
                  v_source.billing_kind,
                  case when v_source.billing_kind is not null and v_source.recurring_amount_auto is not true then v_source.recurring_amount_agorot end,
                  -- the next period: it starts on the source's renewal date and renews after the same term; never
                  -- the source's own renewal date, or a date rule on it would renew the copy again
                  case when v_source.billing_kind is not null then coalesce(v_source.renewal_date, v_source.recurring_start_date) end,
                  -- the term in whole months: the source's term rounded to the nearest month (15 days or more count as a
                  -- month), at least one, so a month end stays a month end (Postgres clamps the day)
                  case when v_source.billing_kind is not null and v_source.renewal_date > v_source.recurring_start_date
                       then (v_source.renewal_date + make_interval(months => greatest(1, (
                              extract(year from age(v_source.renewal_date::timestamp, v_source.recurring_start_date::timestamp)) * 12
                              + extract(month from age(v_source.renewal_date::timestamp, v_source.recurring_start_date::timestamp))
                              + case when extract(day from age(v_source.renewal_date::timestamp, v_source.recurring_start_date::timestamp)) >= 15
                                     then 1 else 0 end)::integer)))::date end)
          returning id into v_id;
        exception when sqlstate 'P0001' then
          get stacked diagnostics v_hint = pg_exception_hint;
          if v_hint = 'limit:max_records' then
            raise exception 'the plan record limit is reached';
          end if;
          raise;
        end;
        -- the source deal's lines, as they are (the deal_lines triggers judge each one; the run already marks its writes
        -- as an automation's, so nothing re-fires). A line the rules no longer let in (a product a person may not offer
        -- any more, a plan without products or discounts) is left out and the step says so; a line whose price list was
        -- removed keeps its price as a manual one.
        if v_source.id is not null then
          v_skipped := 0;
          -- the lines are copied as the server, the same whether the rule runs on its own or a person runs it now:
          -- with the person's session, deal_lines_check would skip every rule for a deal that person may not edit.
          -- The session is put back after the loop and on any error that leaves it.
          v_claims := current_setting('request.jwt.claims', true);
          v_claim_sub := current_setting('request.jwt.claim.sub', true);
          if v_claims is not null then
            perform set_config('request.jwt.claims', '', true);
          end if;
          if v_claim_sub is not null then
            perform set_config('request.jwt.claim.sub', '', true);
          end if;
          begin
          for v_line in
            select l.* from public.deal_lines l
             where l.organization_id = v_org and l.deal_id = v_source.id
             order by l.position, l.created_at, l.id
          loop
            begin
              insert into public.deal_lines (organization_id, deal_id, position, product_id, description, quantity, unit_price_agorot,
                                             discount_bp, discount_agorot, price_includes_vat, vat_exempt, price_source, price_list_id,
                                             billing, currency)
              values (v_org, v_id, v_line.position, v_line.product_id, v_line.description, v_line.quantity, v_line.unit_price_agorot,
                      v_line.discount_bp, v_line.discount_agorot, v_line.price_includes_vat, v_line.vat_exempt,
                      case when v_line.price_source = 'price_list' and v_line.price_list_id is null then 'manual' else v_line.price_source end,
                      v_line.price_list_id, v_line.billing, v_line.currency);
            exception when raise_exception or integrity_constraint_violation or insufficient_privilege then
              v_skipped := v_skipped + 1;
            end;
          end loop;
          exception when others then
            if v_claims is not null then
              perform set_config('request.jwt.claims', v_claims, true);
            end if;
            if v_claim_sub is not null then
              perform set_config('request.jwt.claim.sub', v_claim_sub, true);
            end if;
            raise;
          end;
          if v_claims is not null then
            perform set_config('request.jwt.claims', v_claims, true);
          end if;
          if v_claim_sub is not null then
            perform set_config('request.jwt.claim.sub', v_claim_sub, true);
          end if;
          if v_skipped > 0 then
            v_warning := 'some lines were not copied';
          end if;
        end if;

      elsif v_type = 'create_note' then
        -- AUT-02: a note on the record's timeline (a task's note goes on the records the task is linked to). It is
        -- an 'automation_note', not a person's 'note': it is not contact with the customer (last contact, response
        -- time, activation, lead score) and does not count as activity for a "no activity" rule.
        v_title := left(btrim(replace(coalesce(v_action ->> 'body', ''), '{{name}}', v_name)), 2000);
        if v_title = '' then
          raise exception 'the note is empty';
        end if;
        -- the records the note goes on: the record itself, or a task's links that are not in the recycle bin
        v_note_lead := case when p_entity = 'lead' then p_id when p_entity = 'task' then (v_record ->> 'lead_id')::uuid end;
        v_contact := case when p_entity = 'contact' then p_id when p_entity = 'task' then (v_record ->> 'contact_id')::uuid end;
        v_company := case when p_entity = 'company' then p_id when p_entity = 'task' then (v_record ->> 'company_id')::uuid end;
        v_note_deal := case when p_entity = 'deal' then p_id when p_entity = 'task' then (v_record ->> 'deal_id')::uuid end;
        if p_entity = 'task' then
          if v_note_lead is not null and not exists (
            select 1 from public.leads l where l.organization_id = v_org and l.id = v_note_lead and l.deleted_at is null) then
            v_note_lead := null;
          end if;
          if v_contact is not null and not exists (
            select 1 from public.contacts c where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null) then
            v_contact := null;
          end if;
          if v_company is not null and not exists (
            select 1 from public.companies c where c.organization_id = v_org and c.id = v_company and c.deleted_at is null) then
            v_company := null;
          end if;
          if v_note_deal is not null and not exists (
            select 1 from public.deals d where d.organization_id = v_org and d.id = v_note_deal and d.deleted_at is null) then
            v_note_deal := null;
          end if;
          if num_nonnulls(v_note_lead, v_contact, v_company, v_note_deal) = 0 then
            raise exception 'the task is not linked to a record';
          end if;
        end if;
        -- written by the automation, not by a person: no author (the trigger activities_zz_automation_note clears it
        -- after touch_row, which would set the person who ran the rule by hand)
        insert into public.activities (organization_id, type, body, metadata, lead_id, contact_id, company_id, deal_id, created_by)
        values (
          v_org, 'automation_note', v_title,
          jsonb_build_object('automation_id', p_auto.id, 'automation_name', left(p_auto.name, 80)),
          v_note_lead, v_contact, v_company, v_note_deal, null);

      elsif v_type = 'create_quote' then
        -- AUT-02 (rest): a draft quote from a quote template (QUO-04), on the deal or the contact the rule runs on. The
        -- template is read by its id within the rule's business only. The quote is a draft: never sent, no number.
        -- It is written as the server (the session is put aside, as for a create_deal step's copied lines), so a person
        -- who runs the rule by hand gets the same quote as the rule on its own; the VAT mode is the template's (else the
        -- business's). The owner (owner's answer of 26 October 2026, (ב)): the record's owner while an active member who
        -- is not a viewer; else the step's optional owner_id while usable (a fallback); else no owner and the warning
        -- 'the record owner is not usable, the quote has no owner'.
        v_warning := null;
        v_warnings := '{}'::text[];
        if p_entity not in ('deal', 'contact') then
          raise exception 'a quote is made on a deal or a contact';
        end if;
        if (v_record ->> 'deleted_at') is not null then
          raise exception 'the record is in the recycle bin';
        end if;
        if not app.org_has_feature(v_org, 'quotes') then
          raise exception 'quotes are not in the plan';
        end if;
        select t.* into v_template from public.quote_templates t
         where t.organization_id = v_org and t.id::text = (v_action ->> 'template_id');
        if not found then
          raise exception 'the quote template no longer exists';
        end if;
        -- the record's owner first (they know the customer)
        v_user := app.automation_member(v_org, (v_record ->> 'owner_id')::uuid);
        -- the step's chosen owner only when the record's owner is not usable
        if v_user is null and (v_action ->> 'owner_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          v_user := app.automation_member(v_org, (v_action ->> 'owner_id')::uuid);
        end if;
        -- neither is usable (a chosen owner who is not usable is noted only then, by this same warning)
        if v_user is null then
          v_warnings := v_warnings || 'the record owner is not usable, the quote has no owner'::text;
        end if;
        -- the quote's date as quotes_check sets it (the business's today), valid for 30 days (DEFAULT_VALID_DAYS)
        select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_day
          from public.organizations o where o.id = v_org;
        -- a template with item lines brings its VAT mode (its typed prices are written in it), as applyTemplateToQuote
        v_mode := case when exists (select 1 from public.quote_template_lines tl
                                     where tl.organization_id = v_org and tl.template_id = v_template.id and tl.kind = 'item')
                       then v_template.prices_include_vat
                       else coalesce((select s.prices_include_vat from public.org_document_settings s where s.organization_id = v_org), false) end;
        v_title := btrim(v_name);
        v_title := case when v_title = '' then 'הצעת מחיר' else rtrim(left('הצעת מחיר: ' || v_title, 200)) end;
        v_skipped := 0;
        v_claims := current_setting('request.jwt.claims', true);
        v_claim_sub := current_setting('request.jwt.claim.sub', true);
        if v_claims is not null then
          perform set_config('request.jwt.claims', '', true);
        end if;
        if v_claim_sub is not null then
          perform set_config('request.jwt.claim.sub', '', true);
        end if;
        begin
          -- quotes_check fills a deal's contact and company, or a contact's company
          insert into public.quotes (organization_id, title, deal_id, contact_id, owner_id, valid_until, prices_include_vat, notes, terms)
          values (v_org, v_title,
                  case when p_entity = 'deal' then p_id end,
                  case when p_entity = 'contact' then p_id end,
                  v_user, v_day + 30, v_mode, v_template.notes, v_template.terms)
          returning id, contact_id, company_id into v_id, v_contact, v_company;

          -- PL-03, as the app prices a product line saved without a price (src/features/quotes/template-server.ts): the
          -- customer's price list (plan flag price_lists): the first that is active and valid today of the quote contact's
          -- own list, that contact's company's, the quote's company's; within it the product's tier with the largest
          -- min_quantity not above the line's quantity; then into the quote's VAT mode at the conversion rate
          -- (app.product_line_price, app.price_list_discounted: the SQL mirrors of RVW-27)
          v_list := null;
          if app.org_has_feature(v_org, 'price_lists') then
            v_contact_list := null;
            v_contact_co := null;
            if v_contact is not null then
              select c.price_list_id, c.company_id into v_contact_list, v_contact_co
                from public.contacts c where c.organization_id = v_org and c.id = v_contact;
            end if;
            select l.id into v_list
              from (values (1, v_contact_list),
                           (2, (select co.price_list_id from public.companies co where co.organization_id = v_org and co.id = v_contact_co)),
                           (3, (select co.price_list_id from public.companies co where co.organization_id = v_org and co.id = v_company)))
                   as o(n, list_id)
              join public.price_lists l on l.organization_id = v_org and l.id = o.list_id
             where l.is_active
               and (l.valid_from is null or l.valid_from <= v_day)
               and (l.valid_to is null or l.valid_to >= v_day)
             order by o.n
             limit 1;
          end if;
          v_rate := 0;
          if app.org_charges_vat(v_org) is distinct from false then
            v_rate := coalesce(app.vat_rate_at(v_day), 0);
          end if;

          v_pos := 0;
          for v_tline in
            select tl.* from public.quote_template_lines tl
             where tl.organization_id = v_org and tl.template_id = v_template.id
             order by tl.position, tl.created_at, tl.id
          loop
            v_price := v_tline.unit_price_agorot;
            v_source_kind := 'manual';
            v_list_used := null;
            if v_tline.kind = 'item' and v_tline.product_id is not null then
              -- only a product that may still be offered (quote_lines_check judges this for a person only)
              select p.price_agorot, p.vat_kind = 'taxable' and p.price_includes_vat, p.vat_kind
                into v_p_price, v_p_incl, v_p_kind
                from public.products p
               where p.organization_id = v_org and p.id = v_tline.product_id and p.is_active and p.archived_at is null;
              if not found then
                v_skipped := v_skipped + 1;
                continue;
              end if;
              if v_price is null then
                v_source_kind := 'product';
                v_tier_price := null;
                v_tier_bp := null;
                v_tier_incl := null;
                if v_list is not null then
                  select t.price_agorot, t.discount_bp, t.price_includes_vat into v_tier_price, v_tier_bp, v_tier_incl
                    from public.price_list_lines t
                   where t.organization_id = v_org and t.price_list_id = v_list and t.product_id = v_tline.product_id
                     and t.min_quantity <= v_tline.quantity
                   order by t.min_quantity desc, t.id
                   limit 1;
                  if v_tier_price is not null then
                    v_p_price := v_tier_price;
                    v_p_incl := v_p_kind = 'taxable' and v_tier_incl;
                    v_source_kind := 'price_list';
                    v_list_used := v_list;
                  elsif v_tier_bp is not null then
                    v_p_price := app.price_list_discounted(v_p_price, v_tier_bp);
                    v_source_kind := 'price_list';
                    v_list_used := v_list;
                  end if;
                end if;
                v_price := app.product_line_price(v_p_price, v_p_incl, v_p_kind, v_mode, v_rate);
              end if;
            elsif v_tline.kind = 'group' then
              v_price := 0;
            end if;
            v_pos := v_pos + 1;
            begin
              insert into public.quote_lines (organization_id, quote_id, position, kind, product_id, name, description, quantity,
                                              unit_price_agorot, discount_bp, discount_agorot, vat_exempt, billing, is_optional,
                                              optional_selected, price_source, price_list_id)
              values (v_org, v_id, v_pos, v_tline.kind, v_tline.product_id, v_tline.name, v_tline.description, v_tline.quantity,
                      v_price, v_tline.discount_bp, v_tline.discount_agorot, v_tline.vat_exempt, v_tline.billing, v_tline.is_optional,
                      v_tline.optional_selected, v_source_kind, v_list_used);
            exception when sqlstate 'P0001' or integrity_constraint_violation or insufficient_privilege then
              -- the rules refuse this line today (a plan flag: products, discounts; a constraint): leave it out and count it,
              -- like quote_duplicate. Anything else fails the step, and the quote with it.
              v_skipped := v_skipped + 1;
              v_pos := v_pos - 1;
            end;
          end loop;
        exception when others then
          if v_claims is not null then
            perform set_config('request.jwt.claims', v_claims, true);
          end if;
          if v_claim_sub is not null then
            perform set_config('request.jwt.claim.sub', v_claim_sub, true);
          end if;
          raise;
        end;
        if v_claims is not null then
          perform set_config('request.jwt.claims', v_claims, true);
        end if;
        if v_claim_sub is not null then
          perform set_config('request.jwt.claim.sub', v_claim_sub, true);
        end if;
        if v_skipped > 0 then
          v_warnings := v_warnings || 'some template lines were skipped'::text;
        end if;
        -- COL-05 (owner's answer of 26 October 2026): a customer on hold still gets the quote, with a warning. The rule of
        -- the app's warning at quote creation (CustomerHoldWarning): only with the plan's 'collection' flag; the quote's
        -- contact and its company (quotes_check filled them: the deal's contact and company, else the contact's company);
        -- an active hold (not cleared) on either. The contact's own hold first.
        if app.org_has_feature(v_org, 'collection') then
          if v_contact is not null and exists (
            select 1 from public.customer_holds h
             where h.organization_id = v_org and h.contact_id = v_contact and h.cleared_at is null) then
            v_warnings := v_warnings || 'the customer is on hold'::text;
          end if;
          if v_company is not null and exists (
            select 1 from public.customer_holds h
             where h.organization_id = v_org and h.company_id = v_company and h.cleared_at is null) then
            v_warnings := v_warnings || 'the customer''s company is on hold'::text;
          end if;
        end if;
        v_warning := v_warnings[1];

      elsif v_type = 'send_sms' then
        -- SMS-02: one SMS of the business's template to the record (a deal: its live contact), an OPS-04 message.send job
        -- judged by the queue's own checks (consent for marketing, HEB-09, hours, caps); while the pause holds it waits
        -- null, or the warning: 'customer sending is paused' / 'an SMS was already sent today by this rule' (review F4)
        v_warning := app.automation_send_sms(p_auto, p_entity, p_id,
             case when (v_action ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (v_action ->> 'template_id')::uuid end);

      elsif v_type = 'send_email' then
        -- AUT-08: one email of the business's template to the record (a deal: its live contact), an OPS-04 message.send job
        -- judged by the queue's own checks; null, or the warning: 'customer sending is paused' / 'an email was already sent
        -- today by this rule' / 'too many emails this hour by the person who pressed'
        v_warning := app.automation_send_email(p_auto, p_entity, p_id,
             case when (v_action ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (v_action ->> 'template_id')::uuid end);

      elsif v_type = 'send_whatsapp' then
        -- (821) א: one WhatsApp of the business's approved Cloud template to the record (a deal: its live contact), an OPS-04
        -- message.send job with a send row marked automatic 'automation', judged by the queue and the composer; null, or the
        -- warning: 'customer sending is paused' / 'a WhatsApp was already sent today by this rule' / the service-only rule's
        v_warning := app.automation_send_whatsapp(p_auto, p_entity, p_id,
             case when (v_action ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (v_action ->> 'template_id')::uuid end);

      elsif v_type = 'call_webhook' then
        -- AUT-09 (owner (779) א): one delivery of the step to ONE existing outgoing webhook destination of the business
        -- (API-04's pipeline: signed, retried, switched off after 24 hours of failures, logged); ids only
        -- (app.automation_call_webhook); a destination that is gone or off, a business that cannot write or a plan without
        -- api_access raises, so the step fails and AUT-06 retries it (so does a busy lock of the rule and record); null, or
        -- the warning 'a call to this destination is already waiting' (the loop guard) or 'too many calls for this record'
        -- (10 an hour per rule and record): nothing queued
        v_warning := app.automation_call_webhook(p_auto, p_entity, p_id,
             case when (v_action ->> 'webhook_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (v_action ->> 'webhook_id')::uuid end);

      elsif v_type = 'prepare_document' then
        -- DOC-18: a task for the record's owner to issue a document from the deal or the contact; nothing is issued and
        -- nothing reaches the provider (app.automation_prepare_document); null, or the warning 'an open task to prepare this
        -- document already exists'
        v_warning := app.automation_prepare_document(p_auto, p_entity, p_id, v_action ->> 'document_type');

      else
        raise exception 'unknown action';
      end if;

      v_steps := v_steps || jsonb_build_array(
        jsonb_build_object('action', v_type, 'status', 'ok')
        || case when v_type in ('set_lead_status', 'create_task', 'assign_owner', 'create_deal', 'set_field', 'create_quote', 'send_sms', 'send_email', 'send_whatsapp',
                           'prepare_document', 'call_webhook') and v_warning is not null
                then jsonb_build_object('warning', v_warning) else '{}'::jsonb end
        || case when v_type = 'create_quote' and v_skipped > 0
                then jsonb_build_object('warning_count', v_skipped) else '{}'::jsonb end
        || case when v_type = 'create_quote' and v_warning is not null
                then jsonb_build_object('warnings', to_jsonb(v_warnings)) else '{}'::jsonb end
        || case when v_type = 'assign_owner' and v_warning is not null and v_warning_name is not null
                then jsonb_build_object('warning_name', v_warning_name) else '{}'::jsonb end);
    exception when others then
      v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', v_type, 'status', 'error', 'error', left(sqlerrm, 300)));
    end;
  end loop;
  return v_steps;
end;
$function$;

-- ----------------------------------------------------------------------------
-- The templates' guard: 021500's body plus the automatic mark's rule
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_cloud_templates_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- RVW-23: an outsider gets RLS's plain 42501 and learns nothing about another business
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'whatsapp_inbox'), false) then
      raise exception 'WhatsApp is not in the plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
    end if;
    new.status := 'draft';
    new.rejection_code := null;
    new.meta_template_id := null;
    new.submitted_at := null;
    new.decided_at := null;
    new.created_by := auth.uid();
    -- one insert at a time per business, so two cannot both pass the count
    perform pg_advisory_xact_lock(hashtextextended('whatsapp_cloud_templates:' || new.organization_id::text, 0));
    if (select count(*) from public.whatsapp_cloud_templates t where t.organization_id = new.organization_id) >= 100 then
      raise exception 'too many WhatsApp templates' using errcode = 'P0001', hint = 'whatsapp_cloud_templates:max';
    end if;
  elsif (new.name, new.language, new.category, new.body) is distinct from (old.name, old.language, old.category, old.body) then
    -- a person's change of the content (the server changes only the status columns): a draft or a rejected template only
    if old.status not in ('draft', 'rejected') then
      raise exception 'a submitted template is not changed' using errcode = 'P0001', hint = 'whatsapp_template:locked';
    end if;
    if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'whatsapp_inbox'), false) then
      raise exception 'WhatsApp is not in the plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
    end if;
    new.status := 'draft';
    new.rejection_code := null;
    new.decided_at := null;
    new.submitted_at := null;
  end if;
  new.variables := app.whatsapp_template_variables(new.body);
  if new.variables < 0 then
    raise exception 'the template''s variables are not numbered 1, 2, 3' using errcode = 'P0001', hint = 'whatsapp_template:variables';
  end if;
  -- review (1): a marketing template carries the spam law's envelope, judged on every new or changed content
  if new.category = 'marketing'
     and (tg_op = 'INSERT' or (new.name, new.language, new.category, new.body) is distinct from (old.name, old.language, old.category, old.body))
     and app.whatsapp_marketing_envelope_problem(new.body) is not null then
    raise exception 'a marketing template needs its envelope' using errcode = 'P0001', hint = 'whatsapp_template:marketing_envelope';
  end if;
  -- PKG-03 (773) ג: a template marked as the business's punch card notice is a utility template with exactly 3 variables
  -- ({{1}} first name, {{2}} card name, {{3}} entries left or the last day), judged on a new mark and on every change of the
  -- content of a marked template
  if new.punch_card_kind is not null
     and (tg_op = 'INSERT' or new.punch_card_kind is distinct from old.punch_card_kind
          or (new.name, new.language, new.category, new.body) is distinct from (old.name, old.language, old.category, old.body))
     and (new.category <> 'utility' or new.variables <> 3) then
    raise exception 'a punch card template is a utility template with 3 variables' using errcode = 'P0001', hint = 'whatsapp_template:punch_card';
  end if;
  -- (821) א: a template marked as an automatic message (CAL-12's meeting messages, COL-07's collection reminder) is a utility
  -- template with exactly 3 variables, and never carries the punch card mark too; judged on a new mark and on every change of
  -- the content or of either mark
  if new.automatic_kind is not null
     and (tg_op = 'INSERT' or new.automatic_kind is distinct from old.automatic_kind
          or new.punch_card_kind is distinct from old.punch_card_kind
          or (new.name, new.language, new.category, new.body) is distinct from (old.name, old.language, old.category, old.body))
     and (new.category <> 'utility' or new.variables <> 3 or new.punch_card_kind is not null) then
    raise exception 'an automatic template is a utility template with 3 variables' using errcode = 'P0001', hint = 'whatsapp_template:automatic';
  end if;
  return new;
end;
$$;
revoke all on function app.whatsapp_cloud_templates_guard() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- app.job_payload_ok: 021630's body; collection_document_id and automation_id also on channel whatsapp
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


-- ----------------------------------------------------------------------------
-- CAL-12: app.meeting_customer_queue, 021196's body; the WhatsApp choice
-- ----------------------------------------------------------------------------
create or replace function app.meeting_customer_queue(p_org uuid, p_meeting uuid, p_kind text, p_starts_at timestamptz,
                                                      p_contact uuid, p_lead uuid)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_still boolean;
  v_made_by boolean;
  v_person boolean;
  v_taken boolean;
  v_template uuid;
  v_channel text;
  v_contact uuid;
  v_lead uuid;
  v_problem text;
  v_outcome text;
  v_job uuid;
  v_event timestamptz;
  v_address text;
  v_vars text[];
  v_language text;
begin
  select true, (m.created_by is not null or m.person_scheduled_at is not null) into v_still, v_made_by
    from public.meetings m
   where m.organization_id = p_org and m.id = p_meeting
     and m.status = 'planned' and not m.is_block and m.starts_at = p_starts_at
     and m.contact_id is not distinct from p_contact and m.lead_id is not distinct from p_lead
   for key share;
  if not coalesce(v_still, false) or not app.org_writable(p_org)
     or not coalesce(app.org_has_feature(p_org, 'meeting_reminders'), false) then
    return null;
  end if;
  -- person-made: created or updated by a person, or carried from such a meeting by the customer's own change
  v_person := coalesce(v_made_by, false)
              or exists (select 1 from app.meeting_customer_carried c where c.organization_id = p_org and c.meeting_id = p_meeting);
  insert into app.meeting_customer_messages as r (organization_id, meeting_id, kind, starts_at, outcome, last_attempt_at)
  values (p_org, p_meeting, p_kind, p_starts_at, 'failed', now())
  on conflict (meeting_id, kind, starts_at) do update set last_attempt_at = excluded.last_attempt_at
    where (r.outcome in ('failed', 'replaced', 'no_template', 'cap', 'untrusted') or r.outcome like 'template:%') and r.failures < 3
  returning true into v_taken;
  if not coalesce(v_taken, false) then
    return null;
  end if;
  -- (821) א: the business's approved WhatsApp template for a customer who prefers WhatsApp, else SMS and email as before
  select mt.template_id, mt.channel, mt.contact_id, mt.lead_id into v_template, v_channel, v_contact, v_lead
    from app.meeting_customer_choice(p_org, p_contact, p_lead, 'meeting_' || p_kind, p_meeting) mt;
  if v_channel = 'whatsapp' then
    select t.language into v_language from public.whatsapp_cloud_templates t where t.organization_id = p_org and t.id = v_template;
    v_vars := app.whatsapp_meeting_values(p_org, p_meeting, v_contact, v_lead, v_language);
    if v_vars is null then
      select mt.template_id, mt.channel, mt.contact_id, mt.lead_id into v_template, v_channel, v_contact, v_lead
        from app.meeting_customer_template(p_org, p_contact, p_lead, 'meeting_' || p_kind) mt;
    end if;
  end if;
  if not v_person and not app.meeting_customer_trusted(p_org, p_contact, p_lead) then
    -- a meeting made without a session, for a customer the business never touched
    v_outcome := 'untrusted';
  elsif v_template is null then
    v_outcome := 'no_template';
  else
    -- a Cloud template is judged by Meta's approval (the composer judges it again), not by the message template rule
    v_problem := case when v_channel = 'whatsapp' then null else app.message_template_sendable(p_org, v_template) end;
    if v_problem is not null then
      -- the template cannot be sent as it is: the owners and admins are told (once a template and reason a day)
      perform app.message_send_refused(p_org, v_template, v_problem);
      v_outcome := 'template:' || left(regexp_replace(v_problem, '[^a-z_]', '_', 'g'), 40);
    else
      -- the business's day row first, then the address bucket (one lock order on every path)
      perform app.meeting_customer_lock_day(p_org);
      -- (179) one confirmation per address a day, before the business's daily count is taken (a "moved" message is not
      -- a confirmation: owner (182))
      if p_kind = 'confirm' or not v_person then
        v_address := app.meeting_customer_take_address(p_org, v_channel, v_contact, v_lead, p_kind = 'confirm', not v_person);
      end if;
      if v_address is not null and v_address <> 'ok' then
        v_outcome := v_address;
      elsif not app.meeting_customer_take_day(p_org) then
        v_outcome := 'cap';
      end if;
    end if;
    if v_outcome is null then
      -- a reminder ends with the meeting; a confirmation not sent within 2 hours is cancelled by the send check
      v_event := case when p_kind in ('confirm', 'moved') then least(p_starts_at, now() + interval '2 hours') else p_starts_at end;
      -- see the header: the future sender re-reads the meeting by meeting_id and sends only while it still matches
      if v_channel = 'whatsapp' then
        -- (821) א: the job (ids only) and its send row; the composer re-reads the meeting and fills the values again
        v_job := app.whatsapp_automatic_enqueue(
          p_org, v_contact, v_lead, null, 'meeting', 'meeting_' || p_kind, v_template, 'utility', v_vars,
          jsonb_build_object('message_type', 'meeting_reminder', 'meeting_id', p_meeting,
                             'event_at', to_char(v_event at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
      else
      v_job := app.enqueue_job(
        p_org, 'message.send',
        jsonb_build_object('channel', v_channel, 'message_type', 'meeting_reminder', 'template_id', v_template,
                           'meeting_id', p_meeting,
                           'event_at', to_char(v_event at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
        || case when v_contact is not null then jsonb_build_object('contact_id', v_contact)
                else jsonb_build_object('lead_id', v_lead) end);
      end if;
      v_outcome := 'queued';
    end if;
  end if;
  update app.meeting_customer_messages r set outcome = v_outcome, job_id = v_job
   where r.meeting_id = p_meeting and r.kind = p_kind and r.starts_at = p_starts_at;
  return v_outcome;
end;
$$;
revoke all on function app.meeting_customer_queue(uuid, uuid, text, timestamptz, uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- COL-07: app.collection_customer_message, 021467's body; WhatsApp first for a contact who prefers it
-- ----------------------------------------------------------------------------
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
  v_wa uuid;
  v_wa_vars text[];
  v_wa_language text;
  v_wa_gap boolean := false;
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
    -- (821) א: a contact who PREFERS WhatsApp gets the business's approved collection template first, when its values fill
    -- and the number is not service-blocked on WhatsApp (else the SMS and email choice below, as before)
    if v_preferred = 'whatsapp' then
      v_wa := app.whatsapp_automatic_template(p_org, v_contact, null, 'collection_reminder');
      if v_wa is not null then
        select t.language into v_wa_language from public.whatsapp_cloud_templates t where t.organization_id = p_org and t.id = v_wa;
        v_wa_vars := app.whatsapp_collection_values(p_org, p_document, v_contact, v_wa_language);
        if v_wa_vars is null then
          v_wa := null;
        elsif coalesce(app.consent_service_blocked(p_org, 'whatsapp', v_phone), true) then
          v_wa := null;
          v_blocked := true;
        end if;
      else
        -- review (4), HEB-07 (685) ב: WhatsApp is this English contact's first reachable channel and has no English
        -- template: no other channel is tried; the outcome is no_template (collection_reminders_sent_english tells)
        v_wa_gap := app.whatsapp_english_gap(p_org, v_contact, null, 'collection_reminder');
      end if;
    end if;
    if not ((v_sms and v_phone is not null) or v_email is not null or v_wa is not null or v_wa_gap) then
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
      -- (821) א: nothing to choose when WhatsApp goes
      exit when v_wa is not null or v_wa_gap;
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
    if v_template is null and v_wa is null then
      o_outcome := case when v_blocked then 'blocked' else 'no_template' end;
      return next;
      return;
    end if;
    -- a Cloud template is judged by Meta's approval (the composer judges it again), not by the message template rule
    v_problem := case when v_wa is not null then null else app.message_template_sendable(p_org, v_template) end;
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
    if v_wa is not null then
      -- (821) א: the job (ids only) and its send row; the composer re-reads the stage row and the document
      o_job := app.whatsapp_automatic_enqueue(
        p_org, v_contact, null, null, 'collection', 'collection_reminder', v_wa, 'utility', v_wa_vars,
        jsonb_build_object('message_type', 'collection', 'collection_document_id', p_document,
                           'event_at', to_char(v_event at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
    else
    o_job := app.enqueue_job(
      p_org, 'message.send',
      jsonb_build_object('channel', v_channel, 'message_type', 'collection', 'template_id', v_template,
                         'contact_id', v_contact, 'collection_document_id', p_document,
                         'event_at', to_char(v_event at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
    end if;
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


-- ----------------------------------------------------------------------------
-- public.whatsapp_job_compose: 021525's body; the three automatic kinds judged as their senders
-- ----------------------------------------------------------------------------
create or replace function public.whatsapp_job_compose(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_send app.whatsapp_sends;
  v_org public.organizations;
  v_lead uuid;
  v_contact uuid;
  v_phone text;
  v_raw_phone text;
  v_on boolean;
  v_deal_contact uuid;
  v_conn public.integrations;
  v_secret text;
  v_tpl public.whatsapp_cloud_templates;
  v_charge text;
  v_refusal text;
  v_answer jsonb;
  v_last_conn uuid;
  v_from text;
  v_card public.punch_cards;
  v_mrow app.meeting_customer_messages;
  v_meeting public.meetings;
  v_m_contact uuid;
  v_m_lead uuid;
  v_switch boolean;
  v_offset integer;
  v_auto public.automations;
  v_deal uuid;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now()
     or v_job.send_checked_lease is distinct from p_lease
     or not v_job.usage_counted or v_job.composed_lease is not distinct from p_lease then
    return jsonb_build_object('refused', 'stale');
  end if;
  update app.jobs j set composed_lease = p_lease where j.id = p_job;
  if (v_job.payload ->> 'channel') is distinct from 'whatsapp' then
    -- review (2): every refusal gives the count back
    perform app.whatsapp_usage_give_back(p_job);
    return jsonb_build_object('refused', 'not_whatsapp');
  end if;
  select * into v_send from app.whatsapp_sends s
   where s.job_id = p_job and s.organization_id = v_job.organization_id for update;
  if v_send.job_id is null then
    -- review (2): a message an automatic chooser queued on WhatsApp (PKG-03's punch card notice, from a message template):
    -- a Cloud message outside the window needs an approved Meta template, which such a template is not, so nothing is
    -- sent; the count back, and the owners told once a day per template (never silent)
    perform app.whatsapp_usage_give_back(p_job);
    perform app.message_send_refused(v_job.organization_id,
                                     case when (v_job.payload ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                          then (v_job.payload ->> 'template_id')::uuid end,
                                     'whatsapp_unsupported');
    return jsonb_build_object('refused', 'whatsapp_unsupported');
  end if;
  update app.whatsapp_sends s
     set counted_on = coalesce(s.counted_on, (select (now() at time zone app.intake_zone(o.timezone))::date
                                                from public.organizations o where o.id = s.organization_id))
   where s.job_id = p_job;
  select s.counted_on into v_send.counted_on from app.whatsapp_sends s where s.job_id = p_job;

  -- every refusal below (not the waits) gives the count and the job's charge back
  <<judge>>
  begin
    select * into v_org from public.organizations o where o.id = v_job.organization_id and o.deleted_at is null;
    if v_org.id is not null and coalesce(app.org_deletion_waiting(v_org.id), false) then
      v_refusal := 'paused';
      exit judge;
    end if;
    if v_org.id is null or not coalesce(app.org_writable(v_org.id), false) then
      v_refusal := 'not_writable';
      exit judge;
    end if;
    if coalesce(app.customer_sending_paused(v_org.id), true) then
      v_refusal := 'paused';
      exit judge;
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'whatsapp_inbox'), false) then
      v_refusal := 'feature_off';
      exit judge;
    end if;
    -- review (8): the person who sent it is still an active member who writes (never a viewer); (773) ג an automatic punch
    -- card send has no sender and is judged below as PKG-03's sender; (821) א so are the meeting, collection and automation
    -- sends, each judged below as its own sender
    if v_send.automatic is null and v_send.sent_by is null then
      v_refusal := 'whatsapp_sender_gone';
      exit judge;
    end if;
    if v_send.automatic is null and not exists (
         select 1 from public.memberships m
          where m.organization_id = v_org.id and m.user_id = v_send.sent_by and m.status = 'active' and m.role <> 'viewer') then
      v_refusal := 'whatsapp_sender_gone';
      exit judge;
    end if;
    -- the record, live, with its CURRENT phone; the send row and the payload name the same record
    v_lead := case when (v_job.payload ->> 'lead_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   then (v_job.payload ->> 'lead_id')::uuid end;
    v_contact := case when (v_job.payload ->> 'contact_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      then (v_job.payload ->> 'contact_id')::uuid end;
    if num_nonnulls(v_lead, v_contact) <> 1 or v_lead is distinct from v_send.lead_id or v_contact is distinct from v_send.contact_id then
      v_refusal := 'no_customer';
      exit judge;
    end if;
    if v_lead is not null then
      select l.phone_e164, l.phone into v_phone, v_raw_phone
        from public.leads l where l.organization_id = v_org.id and l.id = v_lead and l.deleted_at is null for key share;
    else
      select c.phone_e164, c.phone into v_phone, v_raw_phone
        from public.contacts c where c.organization_id = v_org.id and c.id = v_contact and c.deleted_at is null for key share;
    end if;
    if not found then
      v_refusal := 'record_gone';
      exit judge;
    end if;
    if nullif(btrim(coalesce(v_phone, '')), '') is null then
      v_refusal := 'no_phone';
      exit judge;
    end if;
    -- the number the send check judged (the record's typed phone, normalized)
    if app.normalize_phone(v_raw_phone) is distinct from v_phone then
      v_refusal := 'address_changed';
      exit judge;
    end if;
    -- a message sent from a deal goes to the deal's contact: still the deal's contact, the deal still live
    if v_job.payload ? 'deal_id' then
      select dl.contact_id into v_deal_contact from public.deals dl
       where dl.organization_id = v_org.id and dl.id::text = (v_job.payload ->> 'deal_id') and dl.deleted_at is null;
      if v_deal_contact is null or v_deal_contact is distinct from v_contact then
        v_refusal := 'customer_changed';
        exit judge;
      end if;
    end if;
    -- owner (770) ב: the live verified connection the customer last wrote to, else the business's first; its token's ciphertext
    select * into v_conn from public.integrations i
     where i.organization_id = v_org.id and i.id = app.whatsapp_record_connection(v_org.id, v_lead, v_contact);
    select s.ciphertext into v_secret from app.integration_secrets s
     where s.organization_id = v_org.id and s.integration_id = v_conn.id;
    if v_conn.id is null or v_secret is null then
      v_refusal := 'no_number';
      exit judge;
    end if;
    if v_send.kind = 'text' then
      if v_send.body is null then
        v_refusal := 'unsupported';
        exit judge;
      end if;
      if coalesce(app.whatsapp_window_until(v_org.id, v_lead, v_contact) > now(), false) is not true then
        v_refusal := 'window_closed';
        exit judge;
      end if;
      -- (770) ב and the delta review: the customer's newest inbound message names the connection it came in on and the number
      -- it came from. Free text goes only from that connection (none recorded = refused, fail closed) and only to that
      -- number, while it is still one of the record's own numbers (its phone, or a contact's further phone); else refused
      select w.integration_id, w.from_e164 into v_last_conn, v_from
        from public.whatsapp_messages w
       where w.organization_id = v_org.id and w.direction = 'inbound'
         and ((v_lead is not null and w.lead_id = v_lead) or (v_contact is not null and w.contact_id = v_contact))
       order by w.occurred_at desc, w.id desc
       limit 1;
      if v_last_conn is null or v_last_conn is distinct from v_conn.id then
        v_refusal := 'window_other_connection';
        exit judge;
      end if;
      if v_from is null then
        v_refusal := 'window_other_number';
        exit judge;
      end if;
      if v_from is distinct from v_phone then
        if v_contact is not null and exists (
             select 1 from public.contact_channels ch
              where ch.organization_id = v_org.id and ch.contact_id = v_contact and ch.kind = 'phone' and ch.value_e164 = v_from) then
          v_phone := v_from;
        else
          v_refusal := 'window_other_number';
          exit judge;
        end if;
      end if;
    else
      select * into v_tpl from public.whatsapp_cloud_templates t
       where t.organization_id = v_org.id and t.id = v_send.template_id for share;
      if v_tpl.id is null or v_tpl.status <> 'approved' or v_tpl.category <> v_send.category then
        v_refusal := 'template_not_approved';
        exit judge;
      end if;
      if v_tpl.category = 'marketing' and app.whatsapp_marketing_envelope_problem(v_tpl.body) is not null then
        v_refusal := 'marketing_envelope';
        exit judge;
      end if;
      -- (773) ג: PKG-03's FUTURE SENDER: the card re-read by punch_card_id, scoped to the job's business and contact, active,
      -- held or paid for by that contact, not past its last day; the key and the business's switch; the template still
      -- marked; the values filled again from the card now
      if v_send.automatic = 'punch_card' then
        -- review 4: the template still carries the notice's own kind
        if (v_job.payload ->> 'message_type') is distinct from 'punch_card_notice'
           or v_contact is null or v_tpl.punch_card_kind is null
           or v_tpl.punch_card_kind is distinct from v_send.notice_kind then
          v_refusal := 'template_changed';
          exit judge;
        end if;
        -- review 6: by the primary key (the payload's id checked first)
        if (v_job.payload ->> 'punch_card_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          select * into v_card from public.punch_cards c
           where c.organization_id = v_org.id and c.id = (v_job.payload ->> 'punch_card_id')::uuid;
        end if;
        if v_card.id is null or v_card.status <> 'active'
           or (v_card.contact_id is distinct from v_contact and v_card.payer_contact_id is distinct from v_contact)
           or (v_card.expires_on is not null
               and v_card.expires_on < (now() at time zone app.intake_zone(v_org.timezone))::date) then
          v_refusal := 'card_changed';
          exit judge;
        end if;
        if not coalesce(app.org_has_feature(v_org.id, 'punch_cards'), false) then
          v_refusal := 'feature_off';
          exit judge;
        end if;
        if not coalesce((select s.customer_messages from public.punch_card_alert_settings s where s.organization_id = v_org.id), false) then
          v_refusal := 'messages_off';
          exit judge;
        end if;
        v_send.variables := app.punch_card_whatsapp_values(v_org.id, v_card.id, v_contact, v_send.notice_kind, v_tpl.language);
        if v_send.variables is null then
          v_refusal := 'card_changed';
          exit judge;
        end if;
        update app.whatsapp_sends s set variables = v_send.variables where s.job_id = p_job;
      end if;
      -- (821) א: CAL-12's FUTURE SENDER (the SMS composer's rule): the queued row by job_id, the meeting re-read FOR KEY SHARE,
      -- still planned, not a block, at the queued start, in the future, with the same customer; the key and the business's
      -- switch of that kind; the template still marked with the send's kind; the values filled again now
      if v_send.automatic = 'meeting' then
        select * into v_mrow from app.meeting_customer_messages r where r.job_id = p_job and r.organization_id = v_org.id;
        if v_mrow.meeting_id is null or (v_job.payload ->> 'message_type') is distinct from 'meeting_reminder'
           or (v_job.payload ->> 'meeting_id') is distinct from v_mrow.meeting_id::text then
          v_refusal := 'meeting_changed';
          exit judge;
        end if;
        select * into v_meeting from public.meetings m
         where m.organization_id = v_org.id and m.id = v_mrow.meeting_id for key share;
        -- the meeting's customer as CAL-12 picks it: its live contact, else its live lead
        select mt.contact_id, mt.lead_id into v_m_contact, v_m_lead
          from (select c.id as contact_id, null::uuid as lead_id from public.contacts c
                 where c.organization_id = v_org.id and c.id = v_meeting.contact_id and c.deleted_at is null
                union all
                select null, l.id from public.leads l
                 where l.organization_id = v_org.id and l.id = v_meeting.lead_id and l.deleted_at is null
                   and not exists (select 1 from public.contacts c where c.organization_id = v_org.id
                                      and c.id = v_meeting.contact_id and c.deleted_at is null)) mt;
        if v_mrow.outcome <> 'queued' or v_meeting.id is null or v_meeting.status <> 'planned' or v_meeting.is_block
           or v_meeting.starts_at <> v_mrow.starts_at or v_meeting.starts_at <= now()
           or v_m_contact is distinct from v_contact or v_m_lead is distinct from v_lead then
          v_refusal := 'meeting_changed';
          exit judge;
        end if;
        select case v_mrow.kind when 'day' then s.meeting_remind_day when 'hour' then s.meeting_remind_hour else s.meeting_confirm end
          into v_switch from public.org_message_settings s where s.organization_id = v_org.id;
        if not coalesce(app.org_has_feature(v_org.id, 'meeting_reminders'), false) or not coalesce(v_switch, false) then
          v_refusal := 'feature_off';
          exit judge;
        end if;
        if v_tpl.automatic_kind is null or v_tpl.automatic_kind is distinct from v_send.notice_kind
           or v_send.notice_kind is distinct from 'meeting_' || v_mrow.kind then
          v_refusal := 'template_changed';
          exit judge;
        end if;
        v_send.variables := app.whatsapp_meeting_values(v_org.id, v_meeting.id, v_contact, v_lead, v_tpl.language);
        if v_send.variables is null then
          v_refusal := 'unfilled_field';
          exit judge;
        end if;
        update app.whatsapp_sends s set variables = v_send.variables where s.job_id = p_job;
      elsif v_send.automatic = 'collection' then
        -- COL-07's FUTURE SENDER: the stage row this job is, app.collection_customer_refusal with the stage's offset
        if (v_job.payload ->> 'message_type') is distinct from 'collection'
           or coalesce(v_job.payload ->> 'collection_document_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          v_refusal := 'document_changed';
          exit judge;
        end if;
        select r.offset_days into v_offset from app.collection_reminders_sent r
         where r.organization_id = v_org.id and r.customer_job_id = p_job
           and r.document_id = (v_job.payload ->> 'collection_document_id')::uuid;
        if not found then
          v_refusal := 'document_changed';
          exit judge;
        end if;
        v_refusal := app.collection_customer_refusal(v_org.id, (v_job.payload ->> 'collection_document_id')::uuid, v_contact, v_offset);
        if v_refusal is not null then
          exit judge;
        end if;
        if v_tpl.automatic_kind is distinct from 'collection_reminder' or v_send.notice_kind is distinct from 'collection_reminder' then
          v_refusal := 'template_changed';
          exit judge;
        end if;
        v_send.variables := app.whatsapp_collection_values(v_org.id, (v_job.payload ->> 'collection_document_id')::uuid, v_contact,
                                                           v_tpl.language);
        if v_send.variables is null then
          v_refusal := 'unfilled_field';
          exit judge;
        end if;
        update app.whatsapp_sends s set variables = v_send.variables where s.job_id = p_job;
      elsif v_send.automatic = 'automation' then
        -- the automation step's sender: the rule still in the business, the service-only rule of its own trigger judged
        -- again (the run's chain was judged when the step queued it), the payload's type matching the category, a template
        -- the system does not send itself; the values filled again now
        if (v_job.payload ->> 'automation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          select * into v_auto from public.automations a
           where a.organization_id = v_org.id and a.id = (v_job.payload ->> 'automation_id')::uuid;
        end if;
        if v_auto.id is null then
          v_refusal := 'automation_gone';
          exit judge;
        end if;
        if v_auto.trigger_type in ('payment_link_failed', 'payment_link_abandoned', 'recurring_charge_failed', 'recurring_charge_failed_final')
           and v_tpl.category <> 'utility' then
          v_refusal := 'service_only';
          exit judge;
        end if;
        if (v_job.payload ->> 'message_type') is distinct from
             (case when v_tpl.category = 'utility' then 'requested_document' when v_tpl.category = 'marketing' then 'marketing' end)
           or v_tpl.punch_card_kind is not null or v_tpl.automatic_kind is not null or v_tpl.variables > 3 then
          v_refusal := 'template_changed';
          exit judge;
        end if;
        if (v_job.payload ->> 'deal_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          v_deal := (v_job.payload ->> 'deal_id')::uuid;
        end if;
        v_send.variables := app.whatsapp_automation_values(v_org.id, v_contact, v_lead, v_deal, v_tpl.variables);
        if v_send.variables is null then
          v_refusal := 'unfilled_field';
          exit judge;
        end if;
        update app.whatsapp_sends s set variables = v_send.variables where s.job_id = p_job;
      end if;
      if v_send.variables is null or cardinality(v_send.variables) <> v_tpl.variables then
        v_refusal := 'template_changed';
        exit judge;
      end if;
    end if;
    -- consent again on the number the message goes to (review of 15 December 2026: judged after the free text's number): a service category (free text the customer opened, utility, authentication) is refused
    -- only on the blocklist or an erasure block; marketing needs no opt-out and a recorded grant (cannot check = refused)
    if v_send.category <> 'marketing' then
      v_on := app.consent_service_blocked(v_org.id, 'whatsapp', v_phone);
      if v_on is null then
        v_refusal := 'consent_unknown';
        exit judge;
      elsif v_on then
        v_refusal := 'consent_blocked';
        exit judge;
      end if;
    else
      v_on := app.consent_suppressed(v_org.id, 'whatsapp', v_phone);
      if v_on is null then
        v_refusal := 'consent_unknown';
        exit judge;
      elsif v_on then
        v_refusal := 'consent_suppressed';
        exit judge;
      elsif app.consent_granted(v_org.id, 'whatsapp', v_phone) is not true then
        v_refusal := 'consent_missing';
        exit judge;
      end if;
    end if;
    -- 24 hours of waiting for the wallet: refused
    if v_send.balance_wait_since is not null and v_send.balance_wait_since < now() - interval '24 hours' then
      v_refusal := 'whatsapp_balance_expired';
      exit judge;
    end if;
  end judge;

  if v_refusal is not null then
    -- as SMS: every refusal but 'stale' gives the count back ('paused' too: the next try is counted again)
    perform app.whatsapp_usage_give_back(p_job);
    return jsonb_build_object('refused', v_refusal);
  end if;

  -- WA-06: the charge, idempotent per job (a later try of a charged job charges nothing again)
  v_charge := app.whatsapp_balance_charge(v_org.id, v_send.category, p_job);
  if v_charge in ('no_balance', 'no_room') then
    -- as SMS-06's balance wait: the count and the rate slot back, the attempt not counted, tried again in 15 minutes
    perform app.whatsapp_usage_give_back(p_job);
    perform app.message_rate_give_back(v_org.id, 'whatsapp', date_trunc('minute', now()));
    -- review (8): a cap waiter, so the owners' "cancel the waiting" (public.message_cancel_waiting) takes it
    update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                          next_run_at = now() + interval '15 minutes', last_error = 'waiting:whatsapp_balance',
                          cap_wait = 'whatsapp_balance'
     where j.id = p_job;
    update app.whatsapp_sends s set balance_wait_since = coalesce(s.balance_wait_since, now()) where s.job_id = p_job;
    return jsonb_build_object('refused', 'whatsapp_balance');
  elsif v_charge is not null then
    -- no customer price (or an unknown category): never sent (fail closed)
    perform app.whatsapp_usage_give_back(p_job);
    return jsonb_build_object('refused', 'no_price');
  end if;
  -- RVW-212 (c): a charge taken again after a give-back (refunded_at set) is stamped now; a later try of a job still
  -- charged (app.whatsapp_balance_charge charged nothing again) keeps the time of its charge
  update app.whatsapp_sends s
     set balance_wait_since = null,
         charged_at = case when s.charged_at is null or s.refunded_at is not null then now() else s.charged_at end,
         refunded_at = null
   where s.job_id = p_job;

  v_answer := jsonb_build_object('to', v_phone, 'phone_number_id', v_conn.external_id, 'integration_id', v_conn.id,
                                 'secret', v_secret, 'kind', v_send.kind);
  if v_send.kind = 'text' then
    return v_answer || jsonb_build_object('text', v_send.body);
  end if;
  return v_answer || jsonb_build_object('template_name', v_tpl.name, 'language', v_tpl.language,
                                        'variables', to_jsonb(v_send.variables));
end;
$$;

revoke all on function public.whatsapp_job_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.whatsapp_job_compose(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- Review (1): app.whatsapp_send_enqueue, 021498's body; only the hourly count reads app.whatsapp_sent_last_hour, so a
-- person's card sends and their button-pressed automation sends share one cap of 60 an hour across every business
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_send_enqueue(p_org uuid, p_kind text, p_record uuid, p_text text, p_template uuid,
                                                     p_variables text[])
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_owner uuid;
  v_team uuid;
  v_deleted timestamptz;
  v_lead uuid;
  v_contact uuid;
  v_c_owner uuid;
  v_c_team uuid;
  v_c_deleted timestamptz;
  v_phone text;
  v_tpl public.whatsapp_cloud_templates;
  v_category text;
  v_vars text[];
  v_balance app.whatsapp_balances;
  v_payload jsonb;
  v_job uuid;
begin
  if v_user is null or p_org is null or p_record is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('lead', 'contact', 'deal') then
    raise exception 'unknown record type' using errcode = 'P0001', hint = 'whatsapp_send:kind';
  end if;
  -- (761) א the card rule: a member who may write (never a viewer or a support session) in a writable business
  if not app.can_write(p_org) then
    raise exception 'not permitted' using errcode = '42501', hint = 'whatsapp_send:not_permitted';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'whatsapp_inbox'), false) then
    raise exception 'WhatsApp is not in the plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
  end if;

  if p_kind = 'lead' then
    select l.owner_id, l.team_id, l.deleted_at, l.phone_e164 into v_owner, v_team, v_deleted, v_phone
      from public.leads l where l.organization_id = p_org and l.id = p_record;
    v_lead := p_record;
  elsif p_kind = 'contact' then
    select c.owner_id, c.team_id, c.deleted_at, c.phone_e164 into v_owner, v_team, v_deleted, v_phone
      from public.contacts c where c.organization_id = p_org and c.id = p_record;
    v_contact := p_record;
  else
    select d.owner_id, d.team_id, d.deleted_at, d.contact_id into v_owner, v_team, v_deleted, v_contact
      from public.deals d where d.organization_id = p_org and d.id = p_record;
  end if;
  if not found or v_deleted is not null or not app.record_email_readable(p_org, p_kind, p_record, v_owner, v_team) then
    raise exception 'record not found' using errcode = 'P0001', hint = 'whatsapp_send:not_found';
  end if;
  if p_kind = 'deal' then
    if v_contact is null then
      raise exception 'the deal has no contact' using errcode = 'P0001', hint = 'whatsapp_send:no_contact';
    end if;
    select c.owner_id, c.team_id, c.deleted_at, c.phone_e164 into v_c_owner, v_c_team, v_c_deleted, v_phone
      from public.contacts c where c.organization_id = p_org and c.id = v_contact;
    if not found or v_c_deleted is not null
       or not app.record_email_readable(p_org, 'contact', v_contact, v_c_owner, v_c_team) then
      raise exception 'the deal has no contact' using errcode = 'P0001', hint = 'whatsapp_send:no_contact';
    end if;
  end if;
  if nullif(btrim(coalesce(v_phone, '')), '') is null then
    raise exception 'the record has no phone' using errcode = 'P0001', hint = 'whatsapp_send:no_phone';
  end if;
  if app.whatsapp_send_connection(p_org) is null then
    raise exception 'no connected WhatsApp number' using errcode = 'P0001', hint = 'whatsapp_send:no_number';
  end if;

  if (p_text is null) = (p_template is null) then
    raise exception 'a text or a template' using errcode = 'P0001', hint = 'whatsapp_send:content';
  end if;
  if p_text is not null then
    if not app.whatsapp_text_ok(p_text) then
      raise exception 'the text is empty or too long' using errcode = 'P0001', hint = 'whatsapp_send:text';
    end if;
    if coalesce(app.whatsapp_window_until(p_org, v_lead, v_contact) > now(), false) is not true then
      raise exception 'the customer''s 24-hour window is closed' using errcode = 'P0001', hint = 'whatsapp_send:window_closed';
    end if;
    v_category := 'service';
  else
    select * into v_tpl from public.whatsapp_cloud_templates t where t.organization_id = p_org and t.id = p_template;
    if not found or v_tpl.status <> 'approved' then
      raise exception 'the template is not approved' using errcode = 'P0001', hint = 'whatsapp_send:template';
    end if;
    v_vars := coalesce(p_variables, '{}'::text[]);
    if cardinality(v_vars) <> v_tpl.variables
       or exists (select 1 from unnest(v_vars) x where not app.whatsapp_variable_ok(x)) then
      raise exception 'the template''s values are missing or invalid' using errcode = 'P0001', hint = 'whatsapp_send:variables';
    end if;
    v_vars := array(select btrim(x) from unnest(v_vars) with ordinality u(x, n) order by n);
    v_category := v_tpl.category;
  end if;

  -- at most 60 a person an hour across every business, counted under a lock of the person so two tabs cannot pass it together
  perform pg_advisory_xact_lock(hashtextextended('whatsapp_send:' || v_user::text, 0));
  -- (821) א review (1): the person's button-pressed automation WhatsApp messages count too (app.whatsapp_sent_last_hour)
  if app.whatsapp_sent_last_hour(v_user) >= app.whatsapp_send_hourly_limit() then
    raise exception 'too many WhatsApp messages this hour' using errcode = 'P0001', hint = 'whatsapp_send:rate';
  end if;

  -- WA-06: the wallet loaded and the category priced (judged after every other refusal; the charge itself is the composer's)
  select * into v_balance from app.whatsapp_balances b where b.organization_id = p_org;
  if v_balance.organization_id is null or v_balance.loaded_at is null then
    raise exception 'no WhatsApp balance' using errcode = 'P0001', hint = 'whatsapp_balance:none';
  end if;
  if not exists (select 1 from app.whatsapp_prices p where p.category = v_category and p.price_agorot is not null) then
    raise exception 'no price for the category' using errcode = 'P0001', hint = 'whatsapp_balance:no_price';
  end if;

  v_payload := jsonb_build_object('channel', 'whatsapp',
                                  'message_type', case when v_category = 'marketing' then 'marketing' else 'requested_document' end,
                                  'sent_by_user_id', v_user)
               || case when p_kind = 'lead' then jsonb_build_object('lead_id', p_record)
                       else jsonb_build_object('contact_id', v_contact) end
               || case when p_kind = 'deal' then jsonb_build_object('deal_id', p_record) else '{}'::jsonb end;
  v_job := app.enqueue_job(p_org, 'message.send', v_payload, null);
  insert into app.whatsapp_sends (job_id, organization_id, lead_id, contact_id, deal_id, kind, body, template_id, variables,
                                  category, sent_by)
  values (v_job, p_org, v_lead, case when v_lead is null then v_contact end, case when p_kind = 'deal' then p_record end,
          case when p_text is not null then 'text' else 'template' end,
          case when p_text is not null then btrim(p_text) end, p_template, case when p_template is not null then v_vars end,
          v_category, v_user);
  return jsonb_build_object('job_id', v_job, 'paused', coalesce(app.customer_sending_paused(p_org), false));
end;
$$;
revoke all on function app.whatsapp_send_enqueue(uuid, text, uuid, text, uuid, text[]) from public, anon, authenticated;
grant execute on function app.whatsapp_send_enqueue(uuid, text, uuid, text, uuid, text[]) to authenticated;

-- ----------------------------------------------------------------------------
-- Review (4): the two outcome triggers of 021467, their bodies plus one branch first: when WhatsApp was the English customer's
-- first reachable channel and had no English template (app.whatsapp_english_gap), the WhatsApp notice goes out
-- (app.whatsapp_english_missing) instead of a judgement of the SMS and email channels the chooser never reached
-- ----------------------------------------------------------------------------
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
  -- (821) א review (4)
  if app.whatsapp_english_gap(new.organization_id, v_contact, v_lead, 'meeting_' || new.kind) then
    perform app.whatsapp_english_missing(new.organization_id, 'meeting_' || new.kind);
    return null;
  end if;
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

create or replace function app.collection_reminders_sent_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_doc public.accounting_documents;
  v_wa_contact uuid;
begin
  select * into v_doc from public.accounting_documents d where d.organization_id = new.organization_id and d.id = new.document_id;
  if v_doc.id is null then
    return null;
  end if;
  -- (821) א review (4): the contact app.collection_customer_message reads (the document's, else its deal's)
  if v_doc.contact_id is not null then
    v_wa_contact := v_doc.contact_id;
  elsif v_doc.deal_id is not null then
    select dl.contact_id into v_wa_contact
      from public.deals dl where dl.organization_id = new.organization_id and dl.id = v_doc.deal_id and dl.deleted_at is null;
  end if;
  if v_wa_contact is not null and app.whatsapp_english_gap(new.organization_id, v_wa_contact, null, 'collection_reminder') then
    perform app.whatsapp_english_missing(new.organization_id, 'collection_reminder');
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
