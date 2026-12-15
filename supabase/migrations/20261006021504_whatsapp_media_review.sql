-- =============================================================================
-- WA-05 / owner (772) ב, the lead's review of 15 December 2026
-- =============================================================================
-- (1) A media row still pending whose text row goes away (its record purged or erased, the business deleted) takes its
--     minted upload path to the orphan cleanup: BEFORE DELETE trigger whatsapp_media_row_gone (app.whatsapp_media_row_gone,
--     definer, no grants), through app.quote_pdf_abandon (which skips a path a files row uses). The worker's claim and
--     record answer such a job gone/finished as before; its path was queued here.
-- (2) The opt-out is never lost quietly: app.whatsapp_inbound_extras judges an opt-out reply OUTSIDE the media step's
--     catch-all. A rate-limited answer fails the entry with hint rate_limited; any other failure of
--     app.whatsapp_inbound_optout (lock conflicts are raised as they are) raises one warning (business, SQLSTATE) and fails
--     the entry with hint whatsapp:optout_failed (the SQLSTATE as its detail). public.whatsapp_inbound counts both as a
--     retry, so the webhook answers non-2xx and Meta posts it again (as an SMS reply's 503); for the second it also writes
--     one app.platform_log line 'whatsapp.optout_failed' {sqlstate} after the entry's work is rolled back (its only change,
--     at the end of this file). A number that cannot be read is logged once ('whatsapp.optout_invalid', the message id).
-- (4) A WhatsApp file follows its message: when a conversion or a merge moves a message to another lead or contact, its
--     stored file (whatsapp_messages.media_file_id) moves with it (AFTER UPDATE trigger whatsapp_messages_media_file_follow,
--     app.whatsapp_media_file_follow, definer, no grants), so purging the converted or merged-away lead never takes it.
--     A merge moves the duplicate's files to the kept record first (app.merge_move_links), then its messages: a file on a
--     lead converted into the message's new contact (the kept, converted lead) follows too.
-- (6) A button's or a list's reply is judged like a text, and Meta's "Stop promotions" button is an opt-out.
-- (9) A document's own file name loses bidi and invisible characters (app.signup_invisible_class) before it is used.
-- Nothing else changes. No destructive statement, no row removal; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- (9) the file's name
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_media_file_name(p_type text, p_declared text, p_mime text, p_at timestamptz,
                                                        p_zone text) returns text
language sql immutable
set search_path = ''
as $$
  select coalesce(
    nullif(btrim(left(translate(regexp_replace(coalesce(p_declared, ''), app.signup_invisible_class(), '', 'g'), '/\', '__'),
                      150)), ''),
    'WhatsApp ' || case p_type when 'image' then 'תמונה' when 'sticker' then 'מדבקה' when 'audio' then 'הודעה קולית'
                               when 'video' then 'סרטון' else 'מסמך' end
      || ' ' || to_char(p_at at time zone p_zone, 'YYYY-MM-DD HH24-MI')
      || coalesce('.' || case p_mime
           when 'image/jpeg' then 'jpg' when 'image/png' then 'png' when 'image/gif' then 'gif' when 'image/webp' then 'webp'
           when 'image/heic' then 'heic' when 'application/pdf' then 'pdf' when 'text/plain' then 'txt' when 'text/csv' then 'csv'
           when 'application/msword' then 'doc'
           when 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' then 'docx'
           when 'application/vnd.ms-excel' then 'xls'
           when 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' then 'xlsx'
           when 'application/vnd.ms-powerpoint' then 'ppt'
           when 'application/vnd.openxmlformats-officedocument.presentationml.presentation' then 'pptx'
           when 'application/zip' then 'zip' end, ''))
$$;
revoke all on function app.whatsapp_media_file_name(text, text, text, timestamptz, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- (1) a pending row's path goes to the orphan cleanup when the row goes
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_media_row_gone() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if old.state = 'pending' and old.upload_path is not null then
    perform app.quote_pdf_abandon(old.organization_id, old.upload_path);
  end if;
  return old;
end;
$$;
revoke all on function app.whatsapp_media_row_gone() from public, anon, authenticated, service_role;

create or replace trigger whatsapp_media_row_gone
  before delete on app.whatsapp_media
  for each row
  when (old.state = 'pending' and old.upload_path is not null)
  execute function app.whatsapp_media_row_gone();

-- ----------------------------------------------------------------------------
-- (4) a stored file follows its message to another lead or contact
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_media_file_follow() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.media_file_id is null or (new.lead_id is null and new.contact_id is null) then
    return null;
  end if;
  update public.files f set lead_id = new.lead_id, contact_id = new.contact_id
   where f.organization_id = new.organization_id and f.id = new.media_file_id
     and ((f.lead_id is not distinct from old.lead_id and f.contact_id is not distinct from old.contact_id)
          -- a merge into a converted lead: merge_move_links already put the file on the kept lead
          or (new.lead_id is null and new.contact_id is not null and f.contact_id is null
              and exists (select 1 from public.leads l
                           where l.organization_id = new.organization_id and l.id = f.lead_id
                             and l.converted_contact_id = new.contact_id)))
     and (f.lead_id is distinct from new.lead_id or f.contact_id is distinct from new.contact_id);
  return null;
end;
$$;
revoke all on function app.whatsapp_media_file_follow() from public, anon, authenticated, service_role;

create or replace trigger whatsapp_messages_media_file_follow
  after update of lead_id, contact_id on public.whatsapp_messages
  for each row
  when (new.media_file_id is not null
        and (old.lead_id is distinct from new.lead_id or old.contact_id is distinct from new.contact_id))
  execute function app.whatsapp_media_file_follow();

-- ----------------------------------------------------------------------------
-- (2), (6) the webhook's step after a text row is written: 021502's body, the opt-out moved out of the catch-all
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
begin
  if p_org is null or p_wm is null or jsonb_typeof(p_item) is distinct from 'object' then
    return;
  end if;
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
      return;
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
    return;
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
    raise warning 'whatsapp media not noted (%): %', p_org, v_state;
  end;
end;
$$;
revoke all on function app.whatsapp_inbound_extras(uuid, uuid, uuid, text, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- (2), the lead's delta review: public.whatsapp_inbound, 021500's body with one more branch in the entry's handler: an
-- opt-out that failed for another reason (hint whatsapp:optout_failed, its SQLSTATE as the detail) counts as a retry and
-- writes one app.platform_log line 'whatsapp.optout_failed' {sqlstate} after the entry's work was rolled back, so a lasting
-- failure is visible; the comment over the extras call says it may now fail the entry. Nothing else changed; the 60 s
-- statement limit (owner (660) א) is set again after the replace.
-- ----------------------------------------------------------------------------
create or replace function public.whatsapp_inbound(p_phone_number_id text, p_messages jsonb, p_statuses jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_messages jsonb := case when jsonb_typeof(p_messages) = 'array' then p_messages else '[]'::jsonb end;
  v_statuses jsonb := case when jsonb_typeof(p_statuses) = 'array' then p_statuses else '[]'::jsonb end;
  v_n integer;
  v_org uuid;
  v_integration uuid;
  v_leads_on boolean;
  v_item jsonb;
  v_id text;
  v_from text;
  v_e164 text;
  v_type text;
  v_body text;
  v_name text;
  v_at timestamptz;
  v_ref jsonb;
  v_utm jsonb;
  v_attr jsonb;
  v_headline text;
  v_contact uuid;
  v_lead uuid;
  v_previous uuid;
  v_previous_contact uuid;
  v_running text;
  v_message uuid;
  -- WA-05: the text row's id, for the media and location step
  v_wm uuid;
  v_token text;
  v_result jsonb;
  v_state text;
  v_hint text;
  v_detail text;
  v_received integer := 0;
  v_duplicates integer := 0;
  v_ignored integer := 0;
  v_retry integer := 0;
  v_failed integer := 0;
  v_refused integer := 0;
  v_settled integer := 0;
begin
  if p_phone_number_id is null or p_phone_number_id !~ '^[0-9]{1,40}$' then
    return jsonb_build_object('refused', 'number');
  end if;
  v_n := jsonb_array_length(v_messages) + jsonb_array_length(v_statuses);
  if v_n > 500 then
    return jsonb_build_object('refused', 'items');
  end if;
  if v_n = 0 then
    return jsonb_build_object('status', 'ok', 'received', 0);
  end if;
  -- the limits are taken before this call by public.whatsapp_inbound_rate_take, in its own short transaction (H1)

  -- only a live AND verified connection takes a number's messages (fail closed, question 752)
  select i.organization_id, i.id into v_org, v_integration from public.integrations i
   where i.provider = 'whatsapp_cloud' and i.external_id = p_phone_number_id and i.status in ('connected', 'error')
     and i.verified_at is not null;
  if v_org is null then
    if exists (select 1 from public.integrations i
                where i.provider = 'whatsapp_cloud' and i.external_id = p_phone_number_id and i.status in ('connected', 'error')) then
      return jsonb_build_object('status', 'not_taken');
    end if;
    return jsonb_build_object('status', 'unknown_number');
  end if;
  -- (750) א the plan key; a cancelled or deleted business (or one waiting for deletion) takes nothing
  if not app.org_has_feature(v_org, 'whatsapp_inbox') or not app.org_takes_leads(v_org) then
    perform app.whatsapp_drop_note(v_org, jsonb_array_length(v_messages), 0, 0, 0);
    return jsonb_build_object('status', 'not_taken');
  end if;
  v_leads_on := app.org_leads_enabled(v_org);

  -- statuses of messages the business sent: forward only (sent -> delivered -> read; failed only from sent)
  with items as (
    select distinct on (x ->> 'id') x ->> 'id' as id, x ->> 'status' as status,
           case when (x ->> 'code') ~ '^[A-Za-z0-9_.:-]{1,64}$' then x ->> 'code' end as code
      from jsonb_array_elements(v_statuses) x
     where jsonb_typeof(x) = 'object' and (x ->> 'id') ~ '^[!-~]{1,200}$'
       and (x ->> 'status') in ('sent', 'delivered', 'read', 'failed')
     order by x ->> 'id', case x ->> 'status' when 'read' then 0 when 'delivered' then 1 when 'sent' then 2 else 3 end
  ),
  done as (
    update public.messages m
       set status = i.status,
           delivered_at = case when i.status in ('delivered', 'read') then coalesce(m.delivered_at, now()) else m.delivered_at end,
           provider_error_code = case when i.status = 'failed' then coalesce(i.code, 'undelivered') else m.provider_error_code end,
           updated_at = now()
      from items i
     where m.organization_id = v_org and m.provider = 'whatsapp_cloud' and m.channel = 'whatsapp'
       and m.direction = 'outbound' and m.provider_message_id = i.id
       and ((i.status = 'failed' and m.status = 'sent')
            or (i.status <> 'failed' and m.status in ('sent', 'delivered', 'read')
                and (case i.status when 'read' then 3 when 'delivered' then 2 else 1 end)
                    > (case m.status when 'read' then 3 when 'delivered' then 2 else 1 end)))
    returning 1
  )
  select count(*) into v_settled from done;

  for v_item in select x from jsonb_array_elements(v_messages) x loop
    begin
      v_contact := null;
      v_lead := null;
      v_previous := null;
      v_previous_contact := null;
      if jsonb_typeof(v_item) <> 'object' then
        v_failed := v_failed + 1;
        continue;
      end if;
      v_id := btrim(coalesce(v_item ->> 'id', ''));
      v_from := btrim(coalesce(v_item ->> 'from', ''));
      if v_id !~ '^[!-~]{1,200}$' or v_from !~ '^[1-9][0-9]{7,14}$' then
        v_failed := v_failed + 1;
        continue;
      end if;
      v_e164 := '+' || v_from;
      v_type := case when v_item ->> 'type' in ('text', 'image', 'audio', 'video', 'document', 'sticker', 'location',
                                                'contacts', 'interactive', 'button', 'reaction', 'order', 'system',
                                                'unsupported')
                     then v_item ->> 'type' else 'other' end;
      v_body := app.whatsapp_body(v_item -> 'body');
      v_name := app.whatsapp_text(v_item -> 'name', 200);
      v_at := case when (v_item ->> 'timestamp') ~ '^[0-9]{1,12}$'
                   then least(now(), greatest(now() - interval '7 days', to_timestamp((v_item ->> 'timestamp')::bigint)))
                   else now() end;
      v_ref := case when jsonb_typeof(v_item -> 'referral') = 'object' then v_item -> 'referral' end;

      -- one sender at a time per business: two posts never make two leads for one new number
      perform pg_advisory_xact_lock(hashtextextended('whatsapp_sender:' || v_org::text || ':' || v_e164, 0));
      if exists (select 1 from public.messages m
                  where m.organization_id = v_org and m.provider = 'whatsapp_cloud' and m.provider_message_id = v_id) then
        v_duplicates := v_duplicates + 1;
        continue;
      end if;

      -- WAB-04: the ad the conversation started from
      v_headline := app.whatsapp_text(v_ref -> 'headline', 200);
      v_utm := case when v_ref is not null then jsonb_strip_nulls(jsonb_build_object(
                 'utm_source', 'whatsapp', 'utm_medium', 'ctwa',
                 'utm_campaign', v_headline,
                 'utm_content', app.whatsapp_text(v_ref -> 'source_id', 200))) end;

      -- (749) ב an open lead first (leads module on), then a contact (its primary phone or a further one)
      if v_leads_on then
        select l.id into v_lead from public.leads l
          join public.lead_statuses s on s.organization_id = l.organization_id and s.id = l.status_id
         where l.organization_id = v_org and l.deleted_at is null and l.converted_at is null
           and s.kind = 'open' and l.phone_e164 = v_e164
         order by l.created_at desc, l.id
         limit 1;
      end if;
      if v_lead is null then
        select c.id into v_contact from public.contacts c
         where c.organization_id = v_org and c.deleted_at is null
           and (c.phone_e164 = v_e164
                or c.id in (select ch.contact_id from public.contact_channels ch
                             where ch.organization_id = v_org and ch.value_e164 = v_e164))
         order by c.created_at desc, c.id
         limit 1;
      end if;
      -- (753) ב a lead with the number that is not open (a closed status, or converted): the most recent one. Converted
      -- into a live contact: the message goes to that contact (as intake's repeat inquiry would). Otherwise it stays
      -- closed and untouched, and the message makes a NEW lead below that points back to it.
      -- review L3: among the number's live leads, one converted into a LIVE contact comes first (its contact takes the
      -- message), before the newest lead is treated as closed
      if v_leads_on and v_lead is null and v_contact is null then
        select l.converted_contact_id into v_previous_contact from public.leads l
          join public.contacts c on c.organization_id = l.organization_id and c.id = l.converted_contact_id
         where l.organization_id = v_org and l.deleted_at is null and l.phone_e164 = v_e164 and c.deleted_at is null
         order by l.created_at desc, l.id
         limit 1;
        if v_previous_contact is not null then
          v_contact := v_previous_contact;
        else
          select l.id into v_previous from public.leads l
           where l.organization_id = v_org and l.deleted_at is null and l.phone_e164 = v_e164
           order by l.created_at desc, l.id
           limit 1;
        end if;
      end if;

      if v_contact is null and v_lead is null then
        -- a reaction or a system notice from an unknown number makes no lead
        if v_type in ('reaction', 'system') then
          v_ignored := v_ignored + 1;
          continue;
        end if;
        -- (748) א through the intake: distribution, notices, source and the leads-off path are intake_submit's own
        v_attr := case when v_ref is not null then jsonb_strip_nulls(v_utm || jsonb_build_object(
                    'ctwa_clid', app.whatsapp_text(v_ref -> 'ctwa_clid', 500),
                    'referrer_url', app.whatsapp_text(v_ref -> 'source_url', 2000))) end;
        v_token := app.whatsapp_intake_form(v_org);
        -- (753) ב: with a closed lead on the number, intake is given the sender WITHOUT the number, so its repeat-inquiry
        -- match (by phone) cannot attach the message to the closed lead; every other rule of intake holds (distribution,
        -- notices, source, limits). The number is written on the new lead right after (below). Intake needs a name, a
        -- phone or an email: a neutral 'WhatsApp' stands in for a missing name and stays the lead's name (RVW-197: the
        -- notice, the inquiry and the intake's events already carry it; review M-a: never the number, so the inquiry's
        -- history holds no stand-in phone).
        v_result := public.intake_submit(v_token, 'whatsapp',
                      jsonb_strip_nulls(jsonb_build_object(
                        'full_name', case when v_previous is null then v_name else coalesce(v_name, 'WhatsApp') end,
                        'phone', case when v_previous is null then v_e164 end,
                        'message', v_body, 'attribution', v_attr)),
                      null, 'whatsapp-cloud', false);
        if v_result ->> 'contact_id' ~ '^[0-9a-f-]{36}$' then
          v_contact := (v_result ->> 'contact_id')::uuid;
        elsif v_result ->> 'lead_id' ~ '^[0-9a-f-]{36}$' then
          v_lead := (v_result ->> 'lead_id')::uuid;
        end if;
        -- review M-b: every "store nothing" answer below raises, so this entry's subtransaction rolls back what intake
        -- wrote; the handler counts it
        if v_contact is null and v_lead is null then
          raise exception 'whatsapp entry not stored' using errcode = 'P0001', hint = 'whatsapp:failed';
        end if;
        -- review M2 (a): intake may answer a record in the bin; nothing is stored on it
        if (v_contact is not null and exists (select 1 from public.contacts c where c.organization_id = v_org
                                                 and c.id = v_contact and c.deleted_at is not null))
           or (v_contact is null and exists (select 1 from public.leads l where l.organization_id = v_org
                                                and l.id = v_lead and l.deleted_at is not null)) then
          raise exception 'whatsapp entry refused' using errcode = 'P0001', hint = 'whatsapp:refused';
        end if;
        if v_previous is not null then
          if v_lead is null or v_contact is not null then
            -- not a new lead of this business (never expected with leads on): nothing is stored
            raise exception 'whatsapp entry not stored' using errcode = 'P0001', hint = 'whatsapp:failed';
          end if;
          -- review M-a: the number is the intake's own data, not a change: the write is marked as an
          -- automation's for its one statement (as transfer_records does), so it starts no automation, then the
          -- previous value comes back
          v_running := current_setting('app.automation_running', true);
          perform set_config('app.automation_running', 'on', true);
          -- RVW-197: only the number; the name stays the one intake made (the sender's, else 'WhatsApp')
          update public.leads l set phone = v_e164
           where l.organization_id = v_org and l.id = v_lead;
          perform set_config('app.automation_running', coalesce(v_running, ''), true);
          -- one server entry with no author on the new lead: the closed lead it follows (its id only, never its name, so
          -- an erasure of the old lead leaves nothing of it here); neither contact nor activity
          insert into public.activities (organization_id, type, lead_id, body, metadata, created_by)
          values (v_org, 'system', v_lead, 'פנייה חדשה ממספר של ליד קודם שנסגר.',
                  jsonb_build_object('kind', 'whatsapp_previous_lead', 'previous_lead_id', v_previous), null);
        end if;
      elsif v_ref is not null then
        -- WAB-04 / SEG-02: a known record moves its last source only (the first source is filled only while empty, DQL-04)
        perform app.attribution_touch(case when v_contact is not null then 'contact' else 'lead' end, v_org,
                                      coalesce(v_contact, v_lead), app.whatsapp_lead_source(v_org), v_headline, v_utm);
      end if;

      insert into public.messages (organization_id, lead_id, contact_id, channel, direction, status, provider,
                                   provider_message_id, occurred_at)
      values (v_org, v_lead, v_contact, 'whatsapp', 'inbound', 'received', 'whatsapp_cloud', v_id, v_at)
      returning id into v_message;
      -- owner (770) ב: the number (connection) the customer wrote to, and the number they wrote from, so a reply goes from
      -- the one to the other
      insert into public.whatsapp_messages (organization_id, message_id, lead_id, contact_id, direction, message_type, body, occurred_at,
                                            integration_id, from_e164)
      values (v_org, v_message, v_lead, v_contact, 'inbound', v_type, v_body, v_at, v_integration, v_e164)
      returning id into v_wm;
      -- WA-05 (owner (769) א): a media item waits for the worker's download, a location keeps its point (never fails the
      -- entry); owner (772) ב: an opt-out reply that cannot be judged now fails the entry, so Meta posts it again
      perform app.whatsapp_inbound_extras(v_org, v_integration, v_wm, v_type, v_item);
      v_received := v_received + 1;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_detail = pg_exception_detail;
      if v_hint = 'whatsapp:optout_failed' then
        -- owner (772) ב, the lead's review: the opt-out failed for another reason than a lock; Meta sends the post again,
        -- and a lasting failure is visible: one log line, outside the entry's rolled-back work (ids and codes only)
        v_retry := v_retry + 1;
        insert into app.platform_log (actor_id, action, organization_id, details)
        values (null, 'whatsapp.optout_failed', v_org,
                jsonb_build_object('sqlstate', case when v_detail ~ '^[0-9A-Z]{5}$' then v_detail end));
      elsif v_hint = 'rate_limited' or v_state in ('40P01', '40001', '55P03', '23505') then
        -- Meta sends the post again; what was stored is not stored twice
        v_retry := v_retry + 1;
      elsif v_hint = 'whatsapp:refused' then
        v_refused := v_refused + 1;
      elsif v_hint = 'whatsapp:failed' then
        v_failed := v_failed + 1;
      else
        v_failed := v_failed + 1;
        raise warning 'whatsapp message not stored (%): %', v_org, v_state;
      end if;
    end;
  end loop;

  -- review L2: what the business never got, counted for the day (a short row lock taken last, right before commit)
  perform app.whatsapp_drop_note(v_org, 0, v_ignored, v_refused, v_failed);
  return jsonb_build_object('status', 'ok', 'received', v_received, 'duplicates', v_duplicates, 'ignored', v_ignored,
                            'retry', v_retry, 'failed', v_failed, 'refused', v_refused, 'statuses', v_settled);
end;
$$;
revoke all on function public.whatsapp_inbound(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.whatsapp_inbound(text, jsonb, jsonb) to service_role;
-- lead intake's exception to the server role's 8 seconds (owner (660) א; a post can make up to 500 records through intake)
alter function public.whatsapp_inbound(text, jsonb, jsonb) set statement_timeout = '60s';
