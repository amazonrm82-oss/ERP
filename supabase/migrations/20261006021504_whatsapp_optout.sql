-- =============================================================================
-- Owner (772) ב: a WhatsApp reply "הסר" is an opt-out, as an SMS reply is (SMS-03, owner (208) ב, (209) ב)
-- =============================================================================
-- Owner, 15 December 2026, answer (772) ב (DECISIONS.md): an inbound WhatsApp TEXT that is an opt-out reply (the SMS word
-- list, app.sms_optout_words = src/features/messaging/sms-optout-words.json, matched on the whole message by
-- app.sms_optout_reply) blocks the number in the business the message arrived at (the verified connection's business, the
-- one public.whatsapp_inbound found), exactly as public.sms_inbound_optout does for SMS:
-- * the number joins the business blocklist on channel 'whatsapp' with the NEW server-only reason 'whatsapp_reply' (hash only;
--   while the consent key is missing the number waits in app.consent_blocklist_pending until the backfill), unless an active
--   entry on 'whatsapp' or 'all' already holds it (an unsubscribe link's own entry does not count and is superseded); one
--   audit entry, counts only. Outside the owners' 100,000 cap (public.consent_blocklist_add_noted, 021210's body with
--   'whatsapp_reply' beside 'sms_reply' in the cap's exclusion; nothing else changed). Like an SMS reply's entry it also
--   stops service messages on that channel (app.consent_service_blocked ignores only 'unsubscribe_link'); an owner removes it
--   as any entry;
-- * every lead and contact whose PRIMARY phone is the number gets the ordinary withdrawn consent on 'whatsapp' (source
--   'unsubscribe', method 'תשובת "הסר" ב-WhatsApp'), unless its state for the address is already out or blocked;
-- * idempotent (a repeated reply answers `already`); at most app.sms_optout_per_minute() (600) opt-outs a minute per business
--   (app.whatsapp_optout_counts, as app.sms_optout_counts), beyond that the reply is stored as a message and not judged.
-- It runs inside app.whatsapp_inbound_extras (021502's body plus the text branch; public.whatsapp_inbound unchanged), after the
-- message is stored, so the reply stays on the record's timeline; a failure there keeps the message (one warning), a lock
-- conflict fails the entry so Meta tries again. The reason list is re-added NOT VALID here and validated in the next file
-- (RVW-136). No destructive statement, no row removal; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The closed list of reasons: 'whatsapp_reply' (server only, beside 'sms_reply')
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint c
                  where c.conrelid = 'public.consent_blocklist'::regclass and c.conname = 'consent_blocklist_reason'
                    and pg_get_constraintdef(c.oid) like '%whatsapp_reply%') then
    alter table public.consent_blocklist drop constraint if exists consent_blocklist_reason;
    alter table public.consent_blocklist add constraint consent_blocklist_reason check (reason in ('person_request', 'complaint', 'legal', 'not_the_person', 'other', 'sms_reply', 'unsubscribe_link', 'whatsapp_reply')) not valid;
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The rate limit: one row per business, the current minute and its count (as app.sms_optout_counts)
-- ----------------------------------------------------------------------------
create table if not exists app.whatsapp_optout_counts (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  minute          timestamptz not null,
  n               integer not null check (n >= 0)
);
alter table app.whatsapp_optout_counts enable row level security;
revoke all on app.whatsapp_optout_counts from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The opt-out (internal; its one caller is app.whatsapp_inbound_extras). public.sms_inbound_optout's body (021210) for the
-- channel 'whatsapp', the reason 'whatsapp_reply' and its own counter; the further-phone count is left out (not answered)
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_inbound_optout(p_org uuid, p_phone text, p_body text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_phone text;
  v_minute timestamptz := date_trunc('minute', now());
  v_n integer;
  v_hash text;
  v_key boolean;
  v_record record;
  v_state text;
  v_written integer := 0;
  v_listed boolean := false;
  v_id uuid;
begin
  if p_org is null or not exists (select 1 from public.organizations o where o.id = p_org) then
    return jsonb_build_object('status', 'unknown_business');
  end if;
  -- only an opt-out reply is counted (an ordinary message never uses the business's minute)
  if not app.sms_optout_reply(p_body) then
    return jsonb_build_object('status', 'ignored');
  end if;
  insert into app.whatsapp_optout_counts as c (organization_id, minute, n) values (p_org, v_minute, 1)
  on conflict (organization_id) do update
    set minute = excluded.minute, n = case when c.minute = excluded.minute then c.n + 1 else 1 end
  returning n into v_n;
  if v_n > app.sms_optout_per_minute() then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  v_phone := app.normalize_phone(p_phone);
  if v_phone is null then
    return jsonb_build_object('status', 'invalid');
  end if;
  -- the blocklist's own business lock (consent_blocklist_add_noted and sms_inbound_optout take the same): one writer, so two
  -- deliveries of the same reply write once
  perform pg_advisory_xact_lock(hashtextextended('consent_blocklist:' || p_org::text, 0));
  v_key := app.consent_key_present();
  v_hash := case when v_key then app.consent_address_hash(p_org, 'phone', v_phone, 1::smallint) end;

  if not exists (
    select 1 from public.consent_blocklist b
     where b.organization_id = p_org and b.removed_at is null and b.kind = 'phone' and b.channel in ('all', 'whatsapp')
       and b.reason <> 'unsubscribe_link'
       and ((v_hash is not null and b.address_hash = v_hash)
            or (b.address_hash is null and exists (select 1 from app.consent_blocklist_pending p
                                                    where p.entry_id = b.id and p.value = v_phone)))) then
    v_id := gen_random_uuid();
    if v_hash is null then
      -- no key: the number waits (schema app, no API access) until the backfill hashes it
      insert into app.consent_blocklist_pending (entry_id, organization_id, kind, value) values (v_id, p_org, 'phone', v_phone);
    end if;
    -- the reply's entry takes the place of a link's own on whatsapp
    perform app.consent_blocklist_supersede_link(p_org, 'phone', 'whatsapp', v_hash);
    insert into public.consent_blocklist (id, organization_id, kind, channel, address_hash, reason, added_by)
    values (v_id, p_org, 'phone', 'whatsapp', v_hash, 'whatsapp_reply', null);
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (p_org, null, 'consent_blocklist_add', 'consent_blocklist', null,
            jsonb_build_object('channel', 'whatsapp', 'reason', 'whatsapp_reply', 'added', 1, 'existing', 0));
    v_listed := true;
  end if;

  -- every record whose PRIMARY phone is the number gets the normal withdrawn consent on whatsapp
  for v_record in
    select 'lead' as kind, l.id from public.leads l where l.organization_id = p_org and l.phone_e164 = v_phone
    union all
    select 'contact', c.id from public.contacts c where c.organization_id = p_org and c.phone_e164 = v_phone
    order by 1, 2
  loop
    if v_key then
      v_state := app.consent_state_of(p_org, 'whatsapp', v_hash,
                                      case when v_record.kind = 'lead' then v_record.id end,
                                      case when v_record.kind = 'contact' then v_record.id end);
    else
      -- no key = no hash to match by: the record is already out only when its latest whatsapp entry made for THIS number
      -- (its address waiting in app.consent_pending_address) is an opt-out
      select case when c.state in ('withdrawn', 'denied') then 'out' end into v_state
        from public.consents c
        join app.consent_pending_address pa on pa.consent_id = c.id and pa.organization_id = c.organization_id
       where c.organization_id = p_org and c.channel = 'whatsapp' and c.state in ('granted', 'withdrawn', 'denied')
         and pa.kind = 'phone' and pa.value = v_phone
         and (case when v_record.kind = 'lead' then c.lead_id else c.contact_id end) = v_record.id
         and not exists (select 1 from public.consents cx where cx.organization_id = c.organization_id and cx.cancels = c.id)
       order by c.created_at desc, c.seq desc
       limit 1;
    end if;
    if v_state is distinct from 'out' and v_state is distinct from 'blocked' then
      insert into public.consents (organization_id, lead_id, contact_id, channel, state, source, method)
      values (p_org,
              case when v_record.kind = 'lead' then v_record.id end,
              case when v_record.kind = 'contact' then v_record.id end,
              'whatsapp', 'withdrawn', 'unsubscribe', 'תשובת "הסר" ב-WhatsApp');
      v_written := v_written + 1;
    end if;
    v_state := null;
  end loop;
  if v_written = 0 and not v_listed then
    return jsonb_build_object('status', 'already');
  end if;
  return jsonb_build_object('status', 'recorded', 'records', v_written, 'blocklisted', v_listed);
end;
$$;
revoke all on function app.whatsapp_inbound_optout(uuid, text, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Owners' cap: 021210's public.consent_blocklist_add_noted with 'whatsapp_reply' left out of the 100,000 too
-- ----------------------------------------------------------------------------
create or replace function public.consent_blocklist_add_noted(p_org uuid, p_channel text, p_addresses text[], p_reason text,
                                                          p_note text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_key boolean;
  v_item text;
  v_kind text;
  v_value text;
  v_hash text;
  v_id uuid;
  v_added integer := 0;
  v_existing integer := 0;
  v_invalid integer[] := '{}';
  i integer;
  -- CNS-06 answer 4: one optional note for the entries of this call
  v_note text := nullif(btrim(p_note), '');
begin
  if auth.uid() is null or p_org is null or not coalesce(app.is_admin(p_org), false) or not coalesce(app.org_writable(p_org), false) then
    raise exception 'owners and admins only' using errcode = '42501';
  end if;
  if p_channel is null or p_channel not in ('all', 'email', 'sms', 'whatsapp', 'phone') then
    raise exception 'unknown channel' using errcode = 'P0001', hint = 'consent_blocklist:channel';
  end if;
  if p_reason is null or p_reason not in ('person_request', 'complaint', 'legal', 'not_the_person', 'other') then
    raise exception 'pick a reason' using errcode = 'P0001', hint = 'consent_blocklist:reason';
  end if;
  if char_length(v_note) > 200 then
    raise exception 'the note is too long' using errcode = 'P0001', hint = 'consent_blocklist:note';
  end if;
  if coalesce(cardinality(p_addresses), 0) = 0 then
    raise exception 'no address' using errcode = 'P0001', hint = 'consent_blocklist:empty';
  end if;
  if cardinality(p_addresses) > 500 then
    raise exception 'too many addresses in one call' using errcode = 'P0001', hint = 'consent_blocklist:too_many';
  end if;
  -- one writer per business at a time (the active-entry count and the repeat check)
  perform pg_advisory_xact_lock(hashtextextended('consent_blocklist:' || p_org::text, 0));
  -- SMS-03 review (5), CNS-09, owner (772) ב: entries an SMS or WhatsApp reply or an unsubscribe link added are not counted
  -- against the owners' 100,000
  if (select count(*) from public.consent_blocklist b
       where b.organization_id = p_org and b.removed_at is null and b.reason not in ('sms_reply', 'whatsapp_reply', 'unsubscribe_link'))
     + cardinality(p_addresses) > 100000 then
    raise exception 'the blocklist is full' using errcode = 'P0001', hint = 'consent_blocklist:max';
  end if;
  v_key := app.consent_key_present();

  for i in 1 .. cardinality(p_addresses) loop
    v_item := nullif(btrim(p_addresses[i]), '');
    continue when v_item is null;
    if position('@' in v_item) > 0 then
      v_kind := 'email';
      v_value := lower(v_item);
      if v_value !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' or char_length(v_value) > 320 then
        v_value := null;
      end if;
    else
      v_kind := 'phone';
      v_value := app.normalize_phone(v_item);
    end if;
    if v_value is null or (p_channel <> 'all' and app.consent_address_kind(p_channel) <> v_kind) then
      v_invalid := v_invalid || i;
      continue;
    end if;
    v_hash := case when v_key then app.consent_address_hash(p_org, v_kind, v_value, 1::smallint) end;
    -- delta review 1: an unsubscribe link's entry (marketing only, lifted by the person's own re-subscribe) never counts as
    -- "already listed": the owner's stronger entry is stored beside it
    if exists (
      select 1 from public.consent_blocklist b
       where b.organization_id = p_org and b.removed_at is null and b.kind = v_kind and b.channel in ('all', p_channel)
         and b.reason <> 'unsubscribe_link'
         and ((v_hash is not null and b.address_hash = v_hash)
              or (b.address_hash is null and exists (select 1 from app.consent_blocklist_pending p
                                                      where p.entry_id = b.id and p.value = v_value)))) then
      v_existing := v_existing + 1;
      continue;
    end if;
    v_id := gen_random_uuid();
    if v_hash is null then
      -- no key: the address waits (schema app, no API access) until the backfill hashes it
      insert into app.consent_blocklist_pending (entry_id, organization_id, kind, value) values (v_id, p_org, v_kind, v_value);
    end if;
    -- delta review 1: the stronger entry takes the place of the link's own on the same channel
    perform app.consent_blocklist_supersede_link(p_org, v_kind, p_channel, v_hash);
    insert into public.consent_blocklist (id, organization_id, kind, channel, address_hash, reason, added_by, note)
    values (v_id, p_org, v_kind, p_channel, v_hash, p_reason, auth.uid(), v_note);
    v_added := v_added + 1;
  end loop;

  if v_added > 0 then
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (p_org, auth.uid(), 'consent_blocklist_add', 'consent_blocklist', null,
            jsonb_build_object('channel', p_channel, 'reason', p_reason, 'added', v_added, 'existing', v_existing)
            -- whether a note was written, never its text (the audit log is not emptied with the person)
            || case when v_note is not null then jsonb_build_object('with_note', true) else '{}'::jsonb end);
  end if;
  return jsonb_build_object('added', v_added, 'existing', v_existing, 'invalid', to_jsonb(v_invalid));
end;
$$;

revoke all on function public.consent_blocklist_add_noted(uuid, text, text[], text, text) from public, anon;
grant execute on function public.consent_blocklist_add_noted(uuid, text, text[], text, text) to authenticated;

-- ----------------------------------------------------------------------------
-- The webhook's step: 021502's app.whatsapp_inbound_extras plus the text branch (owner (772) ב)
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
begin
  if p_org is null or p_wm is null or jsonb_typeof(p_item) is distinct from 'object' then
    return;
  end if;
  begin
    -- owner (772) ב: a text that is an opt-out reply (the SMS word list, the whole message) blocks the number on WhatsApp in
    -- the business the message arrived at, as an SMS reply does on SMS
    if p_type = 'text' then
      perform app.whatsapp_inbound_optout(p_org, w.from_e164, w.body)
         from public.whatsapp_messages w
        where w.organization_id = p_org and w.id = p_wm and w.direction = 'inbound' and w.body is not null
          and w.from_e164 is not null;
      return;
    end if;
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
      return;
    end if;

    if not (coalesce(p_type, '') = any (app.whatsapp_media_types())) or jsonb_typeof(p_item -> 'media') is distinct from 'object' then
      return;
    end if;
    v_media := p_item -> 'media';
    v_id := btrim(coalesce(v_media ->> 'id', ''));
    if v_id !~ '^[!-~]{1,200}$' then
      return;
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
      return;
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
    raise warning 'whatsapp media or opt-out not noted (%): %', p_org, v_state;
  end;
end;
$$;
revoke all on function app.whatsapp_inbound_extras(uuid, uuid, uuid, text, jsonb) from public, anon, authenticated, service_role;
