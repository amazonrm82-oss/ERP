-- ECM-03 (owner 28 December 2026, answer (995) א with conditions): a chat-styled box on the business's website, built on the
-- site widget (SPD-07), whose message lands in the conversation inbox (MSG-07). It is a FORM dressed as a chat, not live chat:
-- * site_widgets.chat_mode (owners/admins, column grants; off by default): the widget's short form is shown as a chat box.
--   The visitor writes a message and MUST leave a phone or an email; the name is optional.
-- * The send goes through the existing public.site_widget_submit (service_role only, called only by the allow-listed
--   src/features/site-widgets/public-server.ts) and so through intake_submit's path: a new lead, or a repeat inquiry on the
--   record intake matched, with intake's own limits (10 per sender in 10 minutes, the sender being the keyed IP hash scoped to
--   the widget by app.site_widget_sender; 500 an hour per form), the honeypot and the CAP-12 flood check. No new public
--   function and no new service-key file.
-- * Only in chat mode, only for a send that is not spam and that intake accepted, the message is ALSO kept as one inbound
--   public.messages row of the new channel 'site' (status 'received', no provider) on the record intake answered (a converted
--   lead's contact). For a NEW lead (template_code 'site_chat.new') its text goes to public.site_chat_messages (read like
--   email_messages: whoever reads the record; no client writes; not audited). For a repeat inquiry on an EXISTING record
--   (template_code 'site_chat.repeat'; owner (996) א's rule: an unproven sender never writes into an existing record) only
--   the message row is kept, so the conversation shows the repeat inquiry and reopens; the text stays where every public
--   form puts it, in intake's inquiry entry on the timeline, and the inbox says the sender is unverified. The messages insert
--   keeps the inbox state (messages_conversation_state, unchanged). At most 20 site messages a record an hour are kept,
--   counted under a per-record transaction lock (the lead or the repeat inquiry is still made). app.site_chat_record never
--   fails the send: any error is a warning and the intake stands.
-- * In chat mode the database judges the way back: a phone that normalizes to a valid E.164 number (app.normalize_phone)
--   or a plain email (app.email_address_ok), and the text; outside chat mode the name is required (the form's own rule,
--   judged here by the widget's stored mode, never by the visitor's claim).
-- * There is no conversation with the anonymous visitor: no visitor id, no cookie, nothing polls. Staff answer through the
--   existing card sends (email, SMS, WhatsApp) on the channel the visitor left.
-- * The text row follows its message when a conversion or a merge moves it (trigger messages_site_chat_follow).
-- * public.site_widget_public answers `chat` (display only); public.site_widget_submit is redefined with its 60 s timeout
--   (021461) kept in the definition.
-- The two check constraints are added NOT VALID here and validated in 021932 (RVW-136). No drop statement of a table or
-- function, no delete statement. Safe to run twice.

-- ----------------------------------------------------------------------------
-- The switch
-- ----------------------------------------------------------------------------
alter table public.site_widgets add column if not exists chat_mode boolean not null default false;
grant insert (chat_mode), update (chat_mode) on public.site_widgets to authenticated;
comment on column public.site_widgets.chat_mode is
  'ECM-03: the widget''s form is shown as a chat box (a form, not live chat); its message also goes to the conversation inbox';

-- ----------------------------------------------------------------------------
-- The channel
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.messages'::regclass and conname = 'messages_channel'
                  and pg_get_constraintdef(oid) like '%site%') then
    alter table public.messages drop constraint if exists messages_channel;
    alter table public.messages add constraint messages_channel
      check (channel in ('email', 'sms', 'whatsapp', 'site')) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.conversation_states'::regclass
                  and conname = 'conversation_states_channels' and pg_get_constraintdef(oid) like '%site%') then
    alter table public.conversation_states drop constraint if exists conversation_states_channels;
    alter table public.conversation_states add constraint conversation_states_channels
      check (channels <@ array['email', 'sms', 'whatsapp', 'site']::text[]) not valid;
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The text of a site chat message
-- ----------------------------------------------------------------------------
create table if not exists public.site_chat_messages (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  message_id      uuid not null,
  lead_id         uuid,
  contact_id      uuid,
  body            text not null,
  created_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint site_chat_messages_message_unique unique (organization_id, message_id),
  constraint site_chat_messages_one_record check (num_nonnulls(lead_id, contact_id) = 1),
  constraint site_chat_messages_body check (char_length(body) between 1 and 2000),
  constraint site_chat_messages_message_fk foreign key (organization_id, message_id)
    references public.messages (organization_id, id) on delete cascade,
  constraint site_chat_messages_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete cascade,
  constraint site_chat_messages_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade
);

comment on table public.site_chat_messages is
  'ECM-03: the text a visitor wrote in the site widget''s chat box, kept with its public.messages row (channel site); read by whoever reads the record; server writes only; not audited';

-- full indexes, so they also cover the foreign keys (test 130)
create index if not exists site_chat_messages_lead_idx on public.site_chat_messages (organization_id, lead_id);
create index if not exists site_chat_messages_contact_idx on public.site_chat_messages (organization_id, contact_id);

alter table public.site_chat_messages enable row level security;
revoke all on public.site_chat_messages from anon, authenticated;
grant select on public.site_chat_messages to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'site_chat_messages'
                  and policyname = 'site_chat_messages_select') then
    -- the rule of messages_select (and activities_select): whoever reads the lead or contact
    create policy site_chat_messages_select on public.site_chat_messages for select to authenticated
      using (app.is_member(organization_id)
             and app.can_read_activity_subject(lead_id, contact_id, null, null));
  end if;
end;
$$;

-- The text follows its message: a conversion (leads_messages_convert) or a merge (app.merge_messages) moves the message row
create or replace function app.messages_site_chat_follow() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  update public.site_chat_messages t
     set lead_id = new.lead_id, contact_id = new.contact_id
   where t.organization_id = new.organization_id and t.message_id = new.id
     and (t.lead_id is distinct from new.lead_id or t.contact_id is distinct from new.contact_id);
  return null;
end;
$$;
revoke all on function app.messages_site_chat_follow() from public, anon, authenticated, service_role;

create or replace trigger messages_site_chat_follow after update of lead_id, contact_id on public.messages
  for each row when (new.channel = 'site') execute function app.messages_site_chat_follow();

-- ----------------------------------------------------------------------------
-- Keeping the visitor's message (called only by public.site_widget_submit)
-- ----------------------------------------------------------------------------
-- The visitor's text as kept: control, format (bidi, zero-width) and other invisible characters removed (the class of
-- app.signup_invisible_class without tab and line feed, so line breaks stay), trimmed, 2,000 characters. Built with chr()
-- only, no backslash escapes.
create or replace function app.site_chat_invisible_class() returns text
language sql immutable
set search_path = ''
as $$
  select '[' || chr(1) || '-' || chr(8) || chr(11) || '-' || chr(31) || chr(127) || '-' || chr(159) || chr(173) || chr(1564)
         || chr(6158) || chr(8203) || '-' || chr(8207) || chr(8232) || '-' || chr(8238) || chr(8288) || '-' || chr(8303)
         || chr(65024) || '-' || chr(65039) || chr(65279) || chr(917504) || '-' || chr(917631)
         || chr(917760) || '-' || chr(917999) || ']'
$$;
revoke all on function app.site_chat_invisible_class() from public, anon, authenticated, service_role;

create or replace function app.site_chat_text(p_text text) returns text
language sql immutable
set search_path = ''
as $$
  select nullif(btrim(left(regexp_replace(coalesce(p_text, ''), app.site_chat_invisible_class(), '', 'g'), 2000),
                      ' ' || chr(9) || chr(10)), '')
$$;
revoke all on function app.site_chat_text(text) from public, anon, authenticated, service_role;

-- A way back to the visitor: a phone that normalizes to a valid E.164 number, or a plain email address
create or replace function app.site_chat_return_ok(p_phone text, p_email text) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(app.normalize_phone(nullif(btrim(coalesce(p_phone, '')), '')) ~ '^[+][1-9][0-9]{7,14}$', false)
      or coalesce(app.email_address_ok(nullif(btrim(coalesce(p_email, '')), '')), false)
$$;
revoke all on function app.site_chat_return_ok(text, text) from public, anon, authenticated, service_role;

-- The record intake answered (a converted lead's contact), live and of the business; else nothing is kept
create or replace function app.site_chat_record(p_org uuid, p_result jsonb, p_text text) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_lead uuid;
  v_contact uuid;
  v_body text := app.site_chat_text(p_text);
  v_message uuid;
  v_repeat boolean := (p_result ->> 'status') = 'duplicate';
begin
  if v_body is null or p_org is null or p_result is null then
    return null;
  end if;
  begin
    if (p_result ->> 'lead_id') ~ '^[0-9a-f-]{36}$' then
      select l.id into v_lead from public.leads l
       where l.organization_id = p_org and l.id = (p_result ->> 'lead_id')::uuid
         and l.deleted_at is null and l.converted_at is null;
    end if;
    if v_lead is null and (p_result ->> 'contact_id') ~ '^[0-9a-f-]{36}$' then
      select c.id into v_contact from public.contacts c
       where c.organization_id = p_org and c.id = (p_result ->> 'contact_id')::uuid and c.deleted_at is null;
    end if;
    if v_lead is null and v_contact is null then
      return null;
    end if;
    -- at most 20 site messages a record an hour (a flood into one conversation from many senders), counted under a lock
    -- per record so parallel sends cannot pass it together
    perform pg_advisory_xact_lock(hashtextextended('site_chat:' || coalesce(v_lead, v_contact)::text, 0));
    if (select count(*) from public.messages m
         where m.organization_id = p_org and m.channel = 'site' and m.occurred_at > now() - interval '1 hour'
           and (case when v_lead is not null then m.lead_id = v_lead else m.contact_id = v_contact end)) >= 20 then
      return null;
    end if;
    insert into public.messages (organization_id, lead_id, contact_id, channel, direction, status, template_code)
    values (p_org, v_lead, v_contact, 'site', 'inbound', 'received',
            case when v_repeat then 'site_chat.repeat' else 'site_chat.new' end)
    returning id into v_message;
    -- owner (996) א: an unproven sender's text is kept with the message only for the NEW lead it made; a repeat inquiry's
    -- text stays in intake's inquiry entry on the timeline, like every public form's
    if not v_repeat then
      insert into public.site_chat_messages (organization_id, message_id, lead_id, contact_id, body)
      values (p_org, v_message, v_lead, v_contact, v_body);
    end if;
    return v_message;
  exception
    when others then
      raise warning 'site chat message not kept (%)', sqlstate;
      return null;
  end;
end;
$$;
revoke all on function app.site_chat_record(uuid, jsonb, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The public side
-- ----------------------------------------------------------------------------
-- 021245's body plus `chat` (display only)
create or replace function public.site_widget_public(p_token text, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_widget public.site_widgets;
  v_bucket integer;
  v_views integer;
  v_phone text;
  v_result jsonb;
begin
  select * into v_widget from public.site_widgets w where w.token = coalesce(p_token, '');
  if not app.site_widget_open(v_widget) then
    raise exception 'site widget not found' using errcode = 'P0002';
  end if;

  -- 60 views per sender in 10 minutes; counted first, so the limit holds under parallel load
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(app.site_widget_sender(v_widget.id, p_ip_hash), 0) % 1024) + 1024) % 1024;
    insert into app.site_widget_view_counts as vc (widget_id, bucket, window_start, views)
    values (v_widget.id, v_bucket, now(), 1)
    on conflict (widget_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > 60 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;

  select app.normalize_phone(coalesce(nullif(btrim(v_widget.phone), ''), o.phone)) into v_phone
    from public.organizations o where o.id = v_widget.organization_id;
  if v_phone !~ '^\+[1-9][0-9]{7,14}$' then
    v_phone := null;
  end if;
  select jsonb_build_object(
           'label', v_widget.button_label,
           'position', v_widget.position,
           'business', o.name,
           'brand', jsonb_build_object('logo', o.logo_path, 'color', o.brand_color),
           'built_with', app.show_built_with(o.id),
           -- digits of a valid E.164 number only (the same rule as the card and the thank-you button)
           'whatsapp', case when v_widget.show_whatsapp and v_phone is not null then substr(v_phone, 2) end,
           'call', case when v_widget.show_call and v_phone is not null then v_phone end,
           -- the short form: a business that takes leads (a read-only or suspended one does)
           'form', v_widget.show_form and app.org_takes_leads(o.id),
           -- ECM-03: the form is shown as a chat box
           'chat', v_widget.show_form and v_widget.chat_mode,
           -- LEGAL-2 (4): the business's display name and contact for the privacy notice under the short form
           'notice', app.privacy_notice_contact(o.id))
    into v_result
    from public.organizations o
   where o.id = v_widget.organization_id;
  return jsonb_strip_nulls(v_result);
end;
$$;
revoke all on function public.site_widget_public(text, text) from public, anon, authenticated;
grant execute on function public.site_widget_public(text, text) to service_role;

-- 020305's body plus the chat branch; the 60 s timeout of 021461 kept
create or replace function public.site_widget_submit(
  p_token      text,
  p_payload    jsonb,
  p_ip_hash    text default null,
  p_user_agent text default null,
  p_is_spam    boolean default false
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
set statement_timeout = '60s'
as $$
declare
  v_widget public.site_widgets;
  v_form_token text;
  v_result jsonb;
  v_chat boolean;
begin
  select * into v_widget from public.site_widgets w where w.token = coalesce(p_token, '');
  if not app.site_widget_open(v_widget) or not v_widget.show_form then
    raise exception 'site widget not found' using errcode = 'P0002';
  end if;
  select f.token into v_form_token from public.forms f
   where f.organization_id = v_widget.organization_id and f.site_widget_id = v_widget.id and f.kind = 'widget';
  if v_form_token is null then
    raise exception 'site widget not found' using errcode = 'P0002';
  end if;
  -- ECM-03: a chat message needs its text and a way back to the visitor (a phone or an email)
  v_chat := v_widget.chat_mode and not coalesce(p_is_spam, false);
  if v_chat and (app.site_chat_text(p_payload ->> 'message') is null
                 or not app.site_chat_return_ok(p_payload ->> 'phone', p_payload ->> 'email')) then
    raise exception 'a chat message needs its text and a valid phone or email' using errcode = '22023', hint = 'site_chat:incomplete';
  end if;
  -- the short form (not a chat) asks for a name; judged by the widget's stored mode, never by what the visitor sent
  if not v_widget.chat_mode and not coalesce(p_is_spam, false)
     and nullif(btrim(coalesce(p_payload ->> 'full_name', '')), '') is null then
    raise exception 'the widget''s form needs a name' using errcode = '22023', hint = 'site_widget:name';
  end if;
  v_result := public.intake_submit(
    v_form_token, 'widget',
    jsonb_strip_nulls(jsonb_build_object(
      'full_name', p_payload -> 'full_name', 'phone', p_payload -> 'phone', 'email', p_payload -> 'email',
      'message', p_payload -> 'message', 'attribution', p_payload -> 'attribution')),
    app.site_widget_sender(v_widget.id, p_ip_hash), p_user_agent, coalesce(p_is_spam, false));
  if v_chat and v_result ->> 'status' in ('accepted', 'duplicate') then
    perform app.site_chat_record(v_widget.organization_id, v_result, p_payload ->> 'message');
  end if;
  return jsonb_build_object('status', case when v_result ->> 'status' in ('accepted', 'duplicate') then 'accepted' else 'spam' end);
end;
$$;
revoke all on function public.site_widget_submit(text, jsonb, text, text, boolean) from public, anon, authenticated;
grant execute on function public.site_widget_submit(text, jsonb, text, text, boolean) to service_role;

notify pgrst, 'reload schema';
