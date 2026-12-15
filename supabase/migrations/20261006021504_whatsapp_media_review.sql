-- =============================================================================
-- WA-05 / owner (772) ב, the lead's review of 15 December 2026
-- =============================================================================
-- (1) A media row still pending whose text row goes away (its record purged or erased, the business deleted) takes its
--     minted upload path to the orphan cleanup: BEFORE DELETE trigger whatsapp_media_row_gone (app.whatsapp_media_row_gone,
--     definer, no grants), through app.quote_pdf_abandon (which skips a path a files row uses). The worker's claim and
--     record answer such a job gone/finished as before; its path was queued here.
-- (2) The opt-out is never lost quietly: app.whatsapp_inbound_extras judges an opt-out reply OUTSIDE the media step's
--     catch-all. A rate-limited answer, or any failure of app.whatsapp_inbound_optout (lock conflicts are raised as they
--     are), fails the entry with hint rate_limited, which public.whatsapp_inbound (unchanged) counts as a retry, so the
--     webhook answers non-2xx and Meta posts it again (as an SMS reply's 503). A number that cannot be read is logged once
--     in app.platform_log ('whatsapp.optout_invalid', the message id only).
-- (4) A WhatsApp file follows its message: when a conversion or a merge moves a message to another lead or contact, its
--     stored file (whatsapp_messages.media_file_id) moves with it (AFTER UPDATE trigger whatsapp_messages_media_file_follow,
--     app.whatsapp_media_file_follow, definer, no grants), so purging the converted or merged-away lead never takes it.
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
     and (f.lead_id is not distinct from old.lead_id and f.contact_id is not distinct from old.contact_id)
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
      raise exception 'whatsapp opt-out not judged' using errcode = 'P0001', hint = 'rate_limited';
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
