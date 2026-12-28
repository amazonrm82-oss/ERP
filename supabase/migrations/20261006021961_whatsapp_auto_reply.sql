-- =============================================================================
-- WA-07 (rest): the automatic out-of-hours reply on WhatsApp and its short routing menu
-- =============================================================================
-- Owner (1025) א (28 December 2026): a reply within 24 hours of an inbound message is free in WhatsApp (the customer service
-- window) and needs no approved template; once a conversation a day, off by default. The rest of WA-07 (the bulk template send)
-- was built in wave 5 (CMP, 021698-021913).
--
-- * org_message_settings.whatsapp_auto_reply (boolean, default false), whatsapp_auto_reply_text (null = the DRAFT default text
--   app.whatsapp_auto_reply_default() = AUTO_REPLY_DEFAULT_TEXT) and whatsapp_auto_reply_menu (jsonb array, 0..5 options, each
--   {label, team_id} or {label, user_id}). Owners and admins of a writable business write them through column grants (the
--   table's policies); members read them. Trigger org_message_settings_auto_reply_check (definer; outsider guard first, so an
--   outsider gets RLS's plain 42501): switching on, or changing the text or the menu, needs the key whatsapp_inbox (hint
--   feature:whatsapp_inbox; switching off never does); the text 1..1,000 characters, no control character but a line break,
--   no {merge field} (hint whatsapp_auto_reply:text); a menu option's label 1..40 on one line, exactly one of a team of the
--   business or an active member who is not a viewer (hint whatsapp_auto_reply:menu); the whole message as sent (text and menu,
--   app.whatsapp_auto_reply_message = autoReplyMessage()) passes the service rule of a WhatsApp service message
--   (app.message_template_problem: no outside link, no glued address, at most 1,000 characters; hint whatsapp_auto_reply:rule,
--   the code as DETAIL). Constraint org_message_settings_auto_reply_shape added not valid here, validated in the next file.
--   Audited as the table is.
-- * The reply (app.whatsapp_auto_reply_queue, definer, no grants, from app.whatsapp_inbound_extras in its own exception block:
--   never fails the entry, but re-raises 40P01/40001/55P03 so Meta posts it again): an inbound CONTENT message
--   (app.whatsapp_engagement_types) that is not an opt-out and not a menu choice, on a lead or contact, while the switch is on,
--   the key held, the business writable and not paused (HEB-09), and the business OUTSIDE its working hours now
--   (app.whatsapp_out_of_hours: a rest day or holiday of CAP-03, a short working day from 15:00, else outside
--   org_calendar_settings.working_hours; a business with no hours set is out of hours only on rest days), the number not
--   service-blocked on WhatsApp, and the WhatsApp path open for a service message (app.whatsapp_automatic_ready(org, 'service',
--   true): a worker asked for the channel, a live verified number, a loaded wallet with a price and room). At most once per
--   record and business day (app.whatsapp_auto_replies, unique per record and day; claimed before the job is queued). It
--   queues one message.send (payload ids only: channel, message_type requested_document as a person's free text, lead_id |
--   contact_id) with a free-text send row marked automatic 'auto_reply' (category service, no sender): the existing worker and
--   composer send it as free text inside the window, at once outside the sending hours (app.whatsapp_reply_exempt), charged
--   as a person's free text (category 'service', WA-06's price), and every queue check (rates, consent, pause) applies.
-- * public.whatsapp_job_compose (021923's body, test 479's pin): an auto_reply row is judged as its sender: the tracking row
--   still names this job (else auto_reply_changed) and the business's switch is still on (else auto_reply_off); then the
--   free-text path (the window, the connection and number the customer wrote from, consent) as for a person.
-- * The menu: a reply that is only a digit 1..5 (spaces, and a dot or a bracket after it, allowed) to the record's latest
--   auto reply that carried a menu, was sent (its message row sent, delivered or read), is at most 24 hours old and was not
--   answered, takes that option once (app.whatsapp_auto_reply_route, definer, no grants): a person option makes that member
--   the conversation's assignee (public.conversation_states.assigned_to) when app.conversation_assignee_ok holds, with
--   MSG-07's bell notice of kind conversation_assigned (the same title, as app.shared_inbox_assign); a team option puts that
--   team on the lead or contact when the record has NO team yet and the team still exists (as the server, marked as an
--   automation's write for its one statement, so it starts no automation). A digit with no such option, or anything else, is an ordinary message. The menu
--   shown is kept on the tracking row, so the digit maps to what the customer saw.
-- * Review fixes (lane review of 28 December 2026): the choice is taken only while the business is writable, not waiting for
--   deletion, holds the key and the switch is still on; only on a live record (not binned, a lead not converted); a team option
--   is applied ONLY to a record with no team yet (lead's decision: a customer's digit never moves who reads a record that
--   already has a team; the person option is unchanged); a choice that applied nothing (a gone team, a member who no longer
--   qualifies, a binned record, a record that already has a team) is not marked as taken. HEB-07: for an English customer
--   (app.customer_locale) the DRAFT default text and the menu's framing are English (AUTO_REPLY_DEFAULT_TEXT_EN); a
--   business-typed text and the labels are sent as typed; the save rule judges both languages.
-- * Accepted (review): a merge or a lead's conversion on the same day breaks the link between the record and its reply (the
--   tracking row stays on the old record: a digit then takes nothing, and the kept record may get one more reply that day).
--   The reply is exempt from the sending hours only; a job held by the per-minute rates can go out a little after the
--   business's opening, so the customer may get an "outside hours" reply a few minutes into the working day.
-- * app.whatsapp_inbound_extras (021506's body; test 482's pin): the opt-out, location and media steps unchanged, then the
--   menu choice and the reply. public.whatsapp_inbound is unchanged.
-- * app.job_reference_columns (021914's body plus one row): the jobs purge never removes a job a tracking row names.
-- * whatsapp_sends_automatic_shape (021914's): an 'auto_reply' row is free text of category service, no notice kind, no
--   sender; added not valid here and validated in the next file.
-- No statement starts with drop (constraints replaced with `alter table ... drop constraint if exists`); nothing is deleted;
-- no escaped code points. Every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The settings
-- ----------------------------------------------------------------------------
alter table public.org_message_settings add column if not exists whatsapp_auto_reply boolean not null default false;
alter table public.org_message_settings add column if not exists whatsapp_auto_reply_text text;
alter table public.org_message_settings add column if not exists whatsapp_auto_reply_menu jsonb not null default '[]'::jsonb;
grant select (whatsapp_auto_reply, whatsapp_auto_reply_text, whatsapp_auto_reply_menu),
      insert (whatsapp_auto_reply, whatsapp_auto_reply_text, whatsapp_auto_reply_menu),
      update (whatsapp_auto_reply, whatsapp_auto_reply_text, whatsapp_auto_reply_menu)
   on public.org_message_settings to authenticated;

alter table public.org_message_settings drop constraint if exists org_message_settings_auto_reply_shape;
alter table public.org_message_settings add constraint org_message_settings_auto_reply_shape
  check ((whatsapp_auto_reply_text is null or char_length(whatsapp_auto_reply_text) between 1 and 1000)
         and jsonb_typeof(whatsapp_auto_reply_menu) = 'array' and jsonb_array_length(whatsapp_auto_reply_menu) <= 5) not valid;

comment on column public.org_message_settings.whatsapp_auto_reply is
  'WA-07 (1025) א: the automatic WhatsApp reply outside working hours, once per conversation and business day';
comment on column public.org_message_settings.whatsapp_auto_reply_text is
  'WA-07: the reply''s text (null = the DRAFT default, app.whatsapp_auto_reply_default())';
comment on column public.org_message_settings.whatsapp_auto_reply_menu is
  'WA-07: the routing menu appended to the reply, 0..5 options {label, team_id | user_id}';

-- the DRAFT default text (= AUTO_REPLY_DEFAULT_TEXT / AUTO_REPLY_DEFAULT_TEXT_EN in src/features/whatsapp/auto-reply.ts);
-- HEB-07: English for an English customer
create or replace function app.whatsapp_auto_reply_default(p_locale text default 'he') returns text
language sql immutable
set search_path = ''
as $$
  select case when p_locale = 'en'
              then 'Thank you for contacting us. We received your message and will get back to you during business hours.'
              else 'תודה על פנייתכם. קיבלנו את ההודעה ונחזור אליכם בשעות הפעילות של העסק.' end
$$;
revoke all on function app.whatsapp_auto_reply_default(text) from public, anon, authenticated, service_role;

-- the message as sent: the text (or the default in the customer's language), then the menu lines, framed in that language;
-- a business-typed text and the labels stay as typed (= autoReplyMessage())
create or replace function app.whatsapp_auto_reply_message(p_text text, p_menu jsonb, p_locale text default 'he') returns text
language sql immutable
set search_path = ''
as $$
  select btrim(coalesce(nullif(btrim(p_text), ''), app.whatsapp_auto_reply_default(p_locale)))
         || case when jsonb_typeof(p_menu) = 'array' and jsonb_array_length(p_menu) > 0 then
              chr(10) || chr(10)
              || case when p_locale = 'en' then 'To choose a topic, reply with a number:' else 'לבחירת נושא, השיבו במספר:' end
              || (select string_agg(chr(10) || n::text || '. ' || btrim(o ->> 'label'), '' order by n)
                    from jsonb_array_elements(p_menu) with ordinality e(o, n))
            else '' end
$$;
revoke all on function app.whatsapp_auto_reply_message(text, jsonb, text) from public, anon, authenticated, service_role;

create or replace function app.org_message_settings_auto_reply_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_opt jsonb;
  v_label text;
  v_team uuid;
  v_user uuid;
  v_own text;
  v_email text;
  v_problem text;
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if tg_op = 'UPDATE' and new.whatsapp_auto_reply is not distinct from old.whatsapp_auto_reply
     and new.whatsapp_auto_reply_text is not distinct from old.whatsapp_auto_reply_text
     and new.whatsapp_auto_reply_menu is not distinct from old.whatsapp_auto_reply_menu then
    return new;
  end if;
  -- an outsider gets RLS's plain refusal and learns nothing about the business
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if tg_op = 'INSERT' and not new.whatsapp_auto_reply and new.whatsapp_auto_reply_text is null
     and new.whatsapp_auto_reply_menu = '[]'::jsonb then
    return new;
  end if;
  -- switching off alone never needs the key
  if not (tg_op = 'UPDATE' and not new.whatsapp_auto_reply
          and new.whatsapp_auto_reply_text is not distinct from old.whatsapp_auto_reply_text
          and new.whatsapp_auto_reply_menu is not distinct from old.whatsapp_auto_reply_menu)
     and not coalesce(app.org_has_feature(new.organization_id, 'whatsapp_inbox'), false) then
    raise exception 'WhatsApp is not in the plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
  end if;
  if new.whatsapp_auto_reply_text is not null then
    new.whatsapp_auto_reply_text := nullif(btrim(new.whatsapp_auto_reply_text), '');
  end if;
  if new.whatsapp_auto_reply_text is not null
     and (char_length(new.whatsapp_auto_reply_text) > 1000
          or new.whatsapp_auto_reply_text ~ ('[' || chr(1) || '-' || chr(9) || chr(11) || '-' || chr(31) || chr(127) || ']')
          or new.whatsapp_auto_reply_text ~ '\{[^{}]*\}') then
    raise exception 'the reply text is invalid' using errcode = 'P0001', hint = 'whatsapp_auto_reply:text';
  end if;
  if new.whatsapp_auto_reply_menu is null or jsonb_typeof(new.whatsapp_auto_reply_menu) <> 'array'
     or jsonb_array_length(new.whatsapp_auto_reply_menu) > 5 then
    raise exception 'the menu is invalid' using errcode = 'P0001', hint = 'whatsapp_auto_reply:menu';
  end if;
  for v_opt in select o from jsonb_array_elements(new.whatsapp_auto_reply_menu) o loop
    if jsonb_typeof(v_opt) <> 'object'
       or exists (select 1 from jsonb_object_keys(v_opt) k where k not in ('label', 'team_id', 'user_id'))
       or jsonb_typeof(v_opt -> 'label') is distinct from 'string'
       or ((v_opt ? 'team_id') = (v_opt ? 'user_id')) then
      raise exception 'the menu is invalid' using errcode = 'P0001', hint = 'whatsapp_auto_reply:menu';
    end if;
    v_label := btrim(v_opt ->> 'label');
    if char_length(v_label) not between 1 and 40
       or v_label ~ ('[' || chr(1) || '-' || chr(31) || chr(127) || ']') then
      raise exception 'the menu is invalid' using errcode = 'P0001', hint = 'whatsapp_auto_reply:menu';
    end if;
    if v_opt ? 'team_id' then
      if coalesce(v_opt ->> 'team_id', '') !~ v_uuid then
        raise exception 'the menu is invalid' using errcode = 'P0001', hint = 'whatsapp_auto_reply:menu';
      end if;
      v_team := (v_opt ->> 'team_id')::uuid;
      if not exists (select 1 from public.teams t where t.organization_id = new.organization_id and t.id = v_team) then
        raise exception 'the menu is invalid' using errcode = 'P0001', hint = 'whatsapp_auto_reply:menu';
      end if;
    else
      if coalesce(v_opt ->> 'user_id', '') !~ v_uuid then
        raise exception 'the menu is invalid' using errcode = 'P0001', hint = 'whatsapp_auto_reply:menu';
      end if;
      v_user := (v_opt ->> 'user_id')::uuid;
      if not exists (select 1 from public.memberships m
                      where m.organization_id = new.organization_id and m.user_id = v_user
                        and m.status = 'active' and m.role <> 'viewer') then
        raise exception 'the menu is invalid' using errcode = 'P0001', hint = 'whatsapp_auto_reply:menu';
      end if;
    end if;
  end loop;
  -- the whole message as it is sent passes the service rule (no outside link, at most 1,000 characters), in Hebrew and in
  -- English (HEB-07: the default text and the menu's framing follow the customer's language)
  select app.website_domain(o.website) into v_own from public.organizations o where o.id = new.organization_id;
  select s.email into v_email from public.org_document_settings s where s.organization_id = new.organization_id;
  v_problem := coalesce(
    app.message_template_problem('whatsapp', 'requested_document', null,
                                 app.whatsapp_auto_reply_message(new.whatsapp_auto_reply_text, new.whatsapp_auto_reply_menu, 'he'),
                                 v_own, v_email),
    app.message_template_problem('whatsapp', 'requested_document', null,
                                 app.whatsapp_auto_reply_message(new.whatsapp_auto_reply_text, new.whatsapp_auto_reply_menu, 'en'),
                                 v_own, v_email));
  if v_problem is not null then
    raise exception 'the reply does not pass the service rule' using errcode = 'P0001', hint = 'whatsapp_auto_reply:rule',
      detail = v_problem;
  end if;
  return new;
end;
$$;
revoke all on function app.org_message_settings_auto_reply_check() from public, anon, authenticated;

create or replace trigger org_message_settings_auto_reply_check
  before insert or update of whatsapp_auto_reply, whatsapp_auto_reply_text, whatsapp_auto_reply_menu
  on public.org_message_settings
  for each row execute function app.org_message_settings_auto_reply_check();

-- ----------------------------------------------------------------------------
-- The send row mark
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
             and sent_by is null)
         or (automatic in ('campaign', 'sequence') and notice_kind is null and kind = 'template'
             and category in ('utility', 'marketing') and sent_by is null)
         or (automatic = 'auto_reply' and notice_kind is null and kind = 'text' and category = 'service'
             and sent_by is null and body is not null)) not valid;

-- ----------------------------------------------------------------------------
-- One reply per record and business day; the menu the customer saw
-- ----------------------------------------------------------------------------
create table if not exists app.whatsapp_auto_replies (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id         uuid,
  contact_id      uuid,
  day             date not null,
  job_id          uuid not null,
  menu            jsonb not null default '[]'::jsonb,
  chosen          integer,
  chosen_at       timestamptz,
  created_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint whatsapp_auto_replies_one_record check (num_nonnulls(lead_id, contact_id) = 1),
  constraint whatsapp_auto_replies_chosen check ((chosen is null) = (chosen_at is null) and (chosen is null or chosen between 1 and 5)),
  constraint whatsapp_auto_replies_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete cascade,
  constraint whatsapp_auto_replies_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade
);
create unique index if not exists whatsapp_auto_replies_lead_day on app.whatsapp_auto_replies (organization_id, lead_id, day)
  where lead_id is not null;
create unique index if not exists whatsapp_auto_replies_contact_day on app.whatsapp_auto_replies (organization_id, contact_id, day)
  where contact_id is not null;
create index if not exists whatsapp_auto_replies_lead_idx on app.whatsapp_auto_replies (organization_id, lead_id);
create index if not exists whatsapp_auto_replies_contact_idx on app.whatsapp_auto_replies (organization_id, contact_id);
create index if not exists whatsapp_auto_replies_job_idx on app.whatsapp_auto_replies (job_id);
alter table app.whatsapp_auto_replies enable row level security;
revoke all on app.whatsapp_auto_replies from public, anon, authenticated, service_role;
comment on table app.whatsapp_auto_replies is
  'WA-07: one automatic out-of-hours WhatsApp reply per record and business day, its job and the menu it carried';

-- ----------------------------------------------------------------------------
-- Outside the business's working hours now
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_out_of_hours(p_org uuid, p_at timestamptz) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_zone text;
  v_hours jsonb;
  v_local timestamp;
begin
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = p_org;
  if v_zone is null then
    return false;
  end if;
  v_local := p_at at time zone v_zone;
  if coalesce(app.org_rest_day(p_org, v_local::date), false) then
    return true;
  end if;
  if coalesce(app.short_work_day(p_org, v_local::date), false) and v_local::time >= time '15:00' then
    return true;
  end if;
  select c.working_hours into v_hours from public.org_calendar_settings c where c.organization_id = p_org;
  if v_hours is null then
    return false;
  end if;
  return not coalesce(app.hours_cover(v_hours, v_local), false);
end;
$$;
revoke all on function app.whatsapp_out_of_hours(uuid, timestamptz) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The menu choice: true when the message took an option
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_auto_reply_route(p_org uuid, p_wm uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_lead uuid;
  v_contact uuid;
  v_body text;
  v_digit integer;
  v_row app.whatsapp_auto_replies;
  v_opt jsonb;
  v_team uuid;
  v_user uuid;
  v_state uuid;
  v_title text;
  v_running text;
  v_done integer;
begin
  -- review 1: the business still takes the choice (writable, not waiting for deletion, the key, the switch still on)
  if not coalesce(app.org_writable(p_org), false) or coalesce(app.org_deletion_waiting(p_org), false)
     or not coalesce(app.org_has_feature(p_org, 'whatsapp_inbox'), false)
     or not coalesce((select s.whatsapp_auto_reply from public.org_message_settings s where s.organization_id = p_org), false) then
    return false;
  end if;
  select w.lead_id, w.contact_id, w.body into v_lead, v_contact, v_body
    from public.whatsapp_messages w
   where w.organization_id = p_org and w.id = p_wm and w.direction = 'inbound';
  if num_nonnulls(v_lead, v_contact) <> 1 or v_body is null or v_body !~ '^\s*[1-5]\s*[.)]?\s*$' then
    return false;
  end if;
  -- review 3: a live record only (not binned; a lead not converted)
  if (v_lead is not null and not exists (select 1 from public.leads l where l.organization_id = p_org and l.id = v_lead
                                            and l.deleted_at is null and l.converted_at is null))
     or (v_contact is not null and not exists (select 1 from public.contacts c where c.organization_id = p_org
                                                  and c.id = v_contact and c.deleted_at is null)) then
    return false;
  end if;
  v_digit := substring(v_body from '[1-5]')::integer;
  select * into v_row from app.whatsapp_auto_replies r
   where r.organization_id = p_org
     and ((v_lead is not null and r.lead_id = v_lead) or (v_contact is not null and r.contact_id = v_contact))
     and r.created_at > now() - interval '24 hours'
   order by r.created_at desc, r.id desc
   limit 1
   for update;
  if v_row.id is null or v_row.chosen is not null or jsonb_array_length(v_row.menu) < v_digit
     or not exists (select 1 from public.messages m
                     where m.organization_id = p_org and m.job_id = v_row.job_id and m.direction = 'outbound'
                       and m.status in ('sent', 'delivered', 'read')) then
    return false;
  end if;
  v_opt := v_row.menu -> (v_digit - 1);
  if (v_opt ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_user := (v_opt ->> 'user_id')::uuid;
    -- review 3: a member who no longer qualifies: nothing applied, the choice not taken
    if not app.conversation_assignee_ok(p_org, v_lead, v_contact, v_user) then
      return false;
    end if;
    perform app.conversation_lock(coalesce(v_lead, v_contact));
    if not exists (select 1 from public.conversation_states cs
                    where cs.organization_id = p_org
                      and ((v_lead is not null and cs.lead_id = v_lead) or (v_lead is null and cs.contact_id = v_contact))) then
      return false;
    end if;
    update public.conversation_states cs set assigned_to = v_user
     where cs.organization_id = p_org and cs.assigned_to is distinct from v_user
       and ((v_lead is not null and cs.lead_id = v_lead) or (v_lead is null and cs.contact_id = v_contact))
    returning cs.id into v_state;
    update app.whatsapp_auto_replies r set chosen = v_digit, chosen_at = now() where r.id = v_row.id;
    if v_state is null then
      -- already this member's conversation
      return true;
    end if;
    -- MSG-07's notice (its trigger answers a person's change only; this is the server's), the same title
    if v_lead is not null then
      select 'הוקצתה לך שיחה עם ליד: '
             || left(coalesce(nullif(btrim(l.full_name), ''), nullif(btrim(l.company_name), ''), 'ליד'), 200)
        into v_title
        from public.leads l where l.organization_id = p_org and l.id = v_lead;
    else
      select 'הוקצתה לך שיחה עם איש קשר: ' || left(coalesce(nullif(btrim(c.full_name), ''), 'איש קשר'), 200)
        into v_title
        from public.contacts c where c.organization_id = p_org and c.id = v_contact;
    end if;
    if v_title is not null then
      insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id)
      values (p_org, v_user, 'conversation_assigned', v_title,
              case when v_lead is not null then 'conversation_lead' else 'conversation_contact' end, coalesce(v_lead, v_contact));
    end if;
    return true;
  elsif (v_opt ->> 'team_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_team := (v_opt ->> 'team_id')::uuid;
    if not exists (select 1 from public.teams t where t.organization_id = p_org and t.id = v_team) then
      return false;
    end if;
    -- the customer's own choice, written as the server and marked as an automation's for its one statement (as
    -- public.whatsapp_inbound writes a number), so it starts no automation; then the previous value comes back.
    -- Review 2 (lead's decision): only a record with NO team yet; a customer's digit never moves who reads a record
    v_running := current_setting('app.automation_running', true);
    perform set_config('app.automation_running', 'on', true);
    if v_lead is not null then
      update public.leads l set team_id = v_team
       where l.organization_id = p_org and l.id = v_lead and l.team_id is null
         and l.deleted_at is null and l.converted_at is null;
    else
      update public.contacts c set team_id = v_team
       where c.organization_id = p_org and c.id = v_contact and c.team_id is null and c.deleted_at is null;
    end if;
    get diagnostics v_done = row_count;
    perform set_config('app.automation_running', coalesce(v_running, ''), true);
    if v_done = 0 then
      return false;
    end if;
    update app.whatsapp_auto_replies r set chosen = v_digit, chosen_at = now() where r.id = v_row.id;
    return true;
  end if;
  return false;
end;
$$;
revoke all on function app.whatsapp_auto_reply_route(uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The reply
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_auto_reply_queue(p_org uuid, p_wm uuid, p_type text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_settings public.org_message_settings;
  v_lead uuid;
  v_contact uuid;
  v_from text;
  v_day date;
  v_row uuid;
  v_job uuid;
  v_menu jsonb := '[]'::jsonb;
  v_opt jsonb;
  v_body text;
  v_own text;
  v_email text;
begin
  if not (coalesce(p_type, '') = any (app.whatsapp_engagement_types())) then
    return;
  end if;
  select * into v_settings from public.org_message_settings s where s.organization_id = p_org;
  if not coalesce(v_settings.whatsapp_auto_reply, false) then
    return;
  end if;
  select w.lead_id, w.contact_id, w.from_e164 into v_lead, v_contact, v_from
    from public.whatsapp_messages w
   where w.organization_id = p_org and w.id = p_wm and w.direction = 'inbound';
  if num_nonnulls(v_lead, v_contact) <> 1 or v_from is null then
    return;
  end if;
  if not coalesce(app.org_has_feature(p_org, 'whatsapp_inbox'), false) or not coalesce(app.org_writable(p_org), false)
     or coalesce(app.org_deletion_waiting(p_org), false) or coalesce(app.customer_sending_paused(p_org), true)
     or not app.whatsapp_out_of_hours(p_org, now()) then
    return;
  end if;
  -- the number the customer wrote from is not blocked for service messages on WhatsApp (cannot check = nothing sent)
  if coalesce(app.consent_service_blocked(p_org, 'whatsapp', v_from), true) then
    return;
  end if;
  if not app.whatsapp_automatic_ready(p_org, 'service', true) then
    return;
  end if;
  -- the menu as it stands now: options whose team or person still qualifies
  for v_opt in select o from jsonb_array_elements(coalesce(v_settings.whatsapp_auto_reply_menu, '[]'::jsonb)) o loop
    if (v_opt ? 'team_id' and exists (select 1 from public.teams t
                                       where t.organization_id = p_org and t.id::text = v_opt ->> 'team_id'))
       or (v_opt ? 'user_id' and app.conversation_assignee_ok(
                                   p_org, v_lead, v_contact,
                                   case when (v_opt ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                        then (v_opt ->> 'user_id')::uuid end)) then
      v_menu := v_menu || jsonb_build_array(v_opt);
    end if;
  end loop;
  -- HEB-07: the customer's language (the default text and the menu's framing; a business-typed text is sent as typed)
  v_body := app.whatsapp_auto_reply_message(v_settings.whatsapp_auto_reply_text, v_menu,
                                            app.customer_locale(p_org, v_contact, v_lead, null));
  select app.website_domain(o.website) into v_own from public.organizations o where o.id = p_org;
  select s.email into v_email from public.org_document_settings s where s.organization_id = p_org;
  if app.message_template_problem('whatsapp', 'requested_document', null, v_body, v_own, v_email) is not null
     or not app.whatsapp_text_ok(v_body) then
    return;
  end if;
  v_day := app.org_zone_today(p_org);
  -- once per record and business day: the row is claimed first (a second message the same day finds it)
  v_job := gen_random_uuid();
  insert into app.whatsapp_auto_replies (organization_id, lead_id, contact_id, day, job_id, menu)
  values (p_org, v_lead, v_contact, v_day, v_job, v_menu)
  on conflict do nothing
  returning id into v_row;
  if v_row is null then
    return;
  end if;
  v_job := app.enqueue_job(p_org, 'message.send',
                           jsonb_build_object('channel', 'whatsapp', 'message_type', 'requested_document')
                           || case when v_contact is not null then jsonb_build_object('contact_id', v_contact)
                                   else jsonb_build_object('lead_id', v_lead) end,
                           null);
  update app.whatsapp_auto_replies r set job_id = v_job where r.id = v_row;
  insert into app.whatsapp_sends (job_id, organization_id, lead_id, contact_id, kind, body, category, sent_by, automatic)
  values (v_job, p_org, v_lead, v_contact, 'text', v_body, 'service', null, 'auto_reply');
end;
$$;
revoke all on function app.whatsapp_auto_reply_queue(uuid, uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The inbound extras: 021506's body (the opt-out, location and media steps unchanged, their early returns now leave the
-- block), then the menu choice and the reply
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
  v_phone text;
  v_body text;
  v_answer jsonb;
  -- WA-07: an opt-out reply never gets the automatic reply
  v_optout boolean := false;
begin
  if p_org is null or p_wm is null or jsonb_typeof(p_item) is distinct from 'object' then
    return;
  end if;
  <<extras>>
  begin
    -- owner (772) ב: a text, or a button's or a list's reply, that is an opt-out reply (the SMS word list, the whole
    -- message) blocks the number on WhatsApp in the business the message arrived at. Review (2): it is never lost quietly:
    -- outside the media step's catch-all, so a rate limit or any failure fails the entry (hint rate_limited, as
    -- public.whatsapp_inbound counts a retry) and Meta posts it again; a number that cannot be read is logged once.
    if p_type in ('text', 'button', 'interactive') then
      select w.from_e164, w.body into v_phone, v_body
        from public.whatsapp_messages w
       where w.organization_id = p_org and w.id = p_wm and w.direction = 'inbound' and w.body is not null
         and w.from_e164 is not null;
      if v_phone is null then
        exit extras;
      end if;
      -- review (6): Meta's own "Stop promotions" button on a marketing template is an opt-out too
      if p_type = 'button' and app.sms_optout_fold(v_body) = 'stoppromotions' then
        v_body := 'stop';
      end if;
      begin
        v_answer := app.whatsapp_inbound_optout(p_org, v_phone, v_body);
      exception when others then
        get stacked diagnostics v_state = returned_sqlstate;
        if v_state in ('40P01', '40001', '55P03') then
          raise;
        end if;
        raise warning 'whatsapp opt-out not judged (%): %', p_org, v_state;
        raise exception 'whatsapp opt-out not judged' using errcode = 'P0001', hint = 'whatsapp:optout_failed', detail = v_state;
      end;
      if v_answer ->> 'status' = 'rate_limited' then
        raise exception 'whatsapp opt-out rate limited' using errcode = 'P0001', hint = 'rate_limited';
      end if;
      if v_answer ->> 'status' = 'invalid' then
        insert into app.platform_log (actor_id, action, organization_id, details)
        values (null, 'whatsapp.optout_invalid', p_org, jsonb_build_object('whatsapp_message_id', p_wm));
      end if;
      v_optout := coalesce(v_answer ->> 'status', '') <> 'ignored';
      exit extras;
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
        exit extras;
      end if;

      if not (coalesce(p_type, '') = any (app.whatsapp_media_types())) or jsonb_typeof(p_item -> 'media') is distinct from 'object' then
        exit extras;
      end if;
      v_media := p_item -> 'media';
      v_id := btrim(coalesce(v_media ->> 'id', ''));
      if v_id !~ '^[!-~]{1,200}$' then
        exit extras;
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
        exit extras;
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
  end extras;

  -- WA-07 (1025) א: the menu choice, else the automatic out-of-hours reply. Never fails the entry (a lock conflict does,
  -- so Meta posts it again); never for an opt-out reply
  if v_optout then
    return;
  end if;
  begin
    if not app.whatsapp_auto_reply_route(p_org, p_wm) then
      perform app.whatsapp_auto_reply_queue(p_org, p_wm, p_type);
    end if;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'whatsapp auto reply not judged (%): %', p_org, v_state;
  end;
end;
$$;
revoke all on function app.whatsapp_inbound_extras(uuid, uuid, uuid, text, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The composer: 021923's body plus the auto_reply branch of the free-text path (marked WA-07)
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
  v_link jsonb;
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
      -- WA-07 (1025) א: the automatic out-of-hours reply, judged as its sender: the tracking row still names this job
      -- and the business's switch is still on; no other automatic kind is free text
      if v_send.automatic is not null then
        if v_send.automatic <> 'auto_reply' then
          v_refusal := 'unsupported';
          exit judge;
        end if;
        if not exists (select 1 from app.whatsapp_auto_replies r
                        where r.organization_id = v_org.id and r.job_id = p_job) then
          v_refusal := 'auto_reply_changed';
          exit judge;
        end if;
        if not coalesce((select s.whatsapp_auto_reply from public.org_message_settings s where s.organization_id = v_org.id), false) then
          v_refusal := 'auto_reply_off';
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
        -- owner (881) ב: a utility template goes as 'requested_document' or 'collection' (the builder's choice), a marketing
        -- one as 'marketing'
        if not coalesce((v_job.payload ->> 'message_type') = any
                          (case when v_tpl.category = 'utility' then array['requested_document', 'collection']
                                when v_tpl.category = 'marketing' then array['marketing'] end), false)
           or v_tpl.punch_card_kind is not null or v_tpl.automatic_kind is not null or v_tpl.variables > 3 then
          v_refusal := 'template_changed';
          exit judge;
        end if;
        -- (881) ב: a collection message needs the plan keys collection needs, judged again now
        if (v_job.payload ->> 'message_type') = 'collection'
           and not (coalesce(app.org_has_feature(v_org.id, 'collection'), false)
                    and coalesce(app.org_has_feature(v_org.id, 'documents'), false)
                    and coalesce(app.org_has_feature(v_org.id, 'payments'), false)) then
          v_refusal := 'feature_off';
          exit judge;
        end if;
        -- owner (896) ב: a collection message goes only while the customer has an active debt document with a balance NOW
        -- (BAL-02's customer, app.customer_open_documents, read as the server); else refused, the usage and charge given back
        if (v_job.payload ->> 'message_type') = 'collection' then
          if (v_job.payload ->> 'deal_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
            v_deal := (v_job.payload ->> 'deal_id')::uuid;
          end if;
          if not app.whatsapp_collection_has_debt(v_org.id, v_contact, v_lead, v_deal) then
            -- the failed message row on the timeline says "לא נשלחה: אין ללקוח חוב פתוח." (one entry, no system line here)
            v_refusal := 'no_open_debt';
            exit judge;
          end if;
        end if;
        if (v_job.payload ->> 'deal_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          v_deal := (v_job.payload ->> 'deal_id')::uuid;
        end if;
        -- owner (882) ב: the step's own field for each variable (none = the fixed order)
        v_send.variables := app.whatsapp_automation_field_values(v_org.id, v_contact, v_lead, v_deal, v_tpl.variables,
                                                                 v_send.variable_fields, v_tpl.language);
        if v_send.variables is null then
          v_refusal := 'unfilled_field';
          exit judge;
        end if;
        update app.whatsapp_sends s set variables = v_send.variables where s.job_id = p_job;
      end if;
      -- owner (884) ב: a template with the meeting link button goes only as the automatic meeting message (nothing else
      -- fills the link)
      if v_send.variables is null or cardinality(v_send.variables) <> v_tpl.variables
         or (v_tpl.meeting_link_button and v_send.automatic is distinct from 'meeting') then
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
  -- review 6: a campaign's or a sequence's message never goes below 0, whatever its category (a utility template's service
  -- overdraft is for messages a customer is owed, not for marketing sends)
  if v_send.automatic in ('campaign', 'sequence') and not app.whatsapp_marketing_floor_room(v_org.id, v_send.category, p_job) then
    v_charge := 'no_room';
  else
    v_charge := app.whatsapp_balance_charge(v_org.id, v_send.category, p_job);
  end if;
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

  -- owner (884) ב: a meeting message whose template carries the link button gets the customer's CAL-10b change or cancel
  -- link, minted last (after every refusal and the charge) through the SMS composer's path, public.meeting_reminder_link
  -- (the meeting judged again, the business's public pages open; a new token replaces the customer's earlier link); its
  -- token is the button's dynamic suffix. A refusal there sends nothing and gives the count and the charge back
  if v_send.kind = 'template' and v_send.automatic = 'meeting' and v_tpl.meeting_link_button then
    v_link := public.meeting_reminder_link(p_job, p_lease);
    if v_link ? 'refused' or coalesce(v_link ->> 'token', '') !~ '^[0-9a-f]{64}$' then
      perform app.whatsapp_usage_give_back(p_job);
      return jsonb_build_object('refused', 'link_refused');
    end if;
  end if;
  v_answer := jsonb_build_object('to', v_phone, 'phone_number_id', v_conn.external_id, 'integration_id', v_conn.id,
                                 'secret', v_secret, 'kind', v_send.kind);
  if v_send.kind = 'text' then
    return v_answer || jsonb_build_object('text', v_send.body);
  end if;
  return v_answer || jsonb_build_object('template_name', v_tpl.name, 'language', v_tpl.language,
                                        'variables', to_jsonb(v_send.variables))
         || case when v_link is not null then jsonb_build_object('button_url_suffix', v_link ->> 'token') else '{}'::jsonb end;
end;
$$;
revoke all on function public.whatsapp_job_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.whatsapp_job_compose(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- The nightly jobs purge never removes a job a tracking row names: app.job_reference_columns (021914's body plus one row)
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
