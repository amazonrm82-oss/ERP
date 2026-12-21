-- =============================================================================
-- CAP-14 / EML-03 / EML-04 follow-up, owner (784) א: inbound email attachments are kept as record files
-- =============================================================================
-- Owner, 16 December 2026, answer (784) א: the attachments of an inbound email are stored per ALLOWED_TYPES and within the
-- storage quota (storage_gb), with database tests, an independent review and an "In use" line. 021515 only counted them.
--
-- Where they go. Only where the email itself is kept:
-- * CAP-14 (leads-) and EML-04 (reply+): the email is an inbound public.messages row with its public.email_messages text on
--   ONE lead or contact; each kept attachment becomes a record file of that record. An unproven sender whose intake matched
--   an existing record keeps no text there (021515), so no attachment either.
-- * EML-03 (bcc-): the email is logged as an `email` entry by the person on up to 20 records; the attachments are kept ONCE,
--   as files of the FIRST entry (the newest matching record), files.activity_id, so they show under that entry like a note's
--   files (REC-07). Never copied to the other entries' records.
--
-- How (approach (a): no new job kind; the webhook already holds the bytes, or its adapter fetches them):
-- 1. public.email_inbound (021548's body; only changes: the first BCC entry's id is kept, and after the email is stored
--    app.email_attachments_note is called once and its answer handed back as `uploads` when not empty) passes the
--    attachment list the webhook sent (`attachment_files`: [{filename, content_type, size}], metadata only, never bytes).
--    app.email_attachments_note (definer, no grants; its own exception block, so the email is never lost over its
--    attachments; 40P01/40001/55P03 raised again so the provider retries) judges each, in order:
--      at most app.email_attachments_per_email() (10) an email, the rest `too_many`; the declared type, folded
--      (app.whatsapp_media_mime), in app.file_allowed_types(), else `type`; a declared size of 1..25 MB, else `size`; at
--      most app.email_attachments_daily_limit() (500) kept or pending a business a UTC day, and (independent review, MEDIUM)
--      at most 500 MB of them, of which at most 100 MB from mail whose sender is NOT proven (EVERY CAP-14 leads- email,
--      aligned or not; an EML-04 reply whose From the provider did not align: raw DMARC, the reply token limits who can
--      send; BCC mail is always proven, it is refused unless aligned), else `daily_limit` (app.email_attachments_daily_bytes(); a
--      transaction may only lower the three numbers); an unproven sender's file at most 5 MB, else `size`; room in the
--      storage quota for it now (app.files_quota_ok), else `quota`.
--    Each listed item gets one row in app.email_attachments (no grants; ids, the cleaned file name, the declared type and
--    size, the state and a closed code); an accepted one gets a minted path `<org>/<uuid>` and state `pending`, and the
--    answer {index, id, path}. Not stored at arrival = state `not_stored` with its code, counted on the email.
-- 2. The webhook (src/features/inbound-email/webhook.ts, the same service client) uploads each answered attachment to that
--    path only (bucket record-files, upsert off, the declared type), then calls public.email_attachment_record(id,
--    outcome, code) (NEW service_role function; the only other new service-key call): within
--    app.email_attachment_window() (15 minutes) of the row, it keeps a files row ONLY after the object at the row's path is
--    there with exactly the declared size and type, the type is allowed, the size is 1..25 MB, the business still takes
--    inbound email (plan key `email_inbound`, app.org_takes_leads), the record the email or entry belongs to NOW is live,
--    and the quota (under files_before_insert's own lock) has room; the row is a confirmed record file with no uploader
--    (the server). Else the row ends not stored with its code (type|size|quota|record_gone|feature_off|provider|
--    unavailable|expired) and an unused path goes to the orphan cleanup (app.quote_pdf_abandon, which skips a path a files
--    row uses). The webhook reports `provider` (the adapter could not give the bytes, an upload failed) or `size` (the
--    bytes differ from the declared size) without uploading.
-- 3. public.email_messages gains server-only attachment_file_ids (the stored files, in order) and attachments_not_stored
--    ({code: count}); the timeline shows "קבצים מצורפים: N" with links through the file route (/o/[org]/files/[id]), and why
--    others were not kept. A stored file is an ordinary record file: read by whoever reads the record, counted in storage_gb,
--    removable, removed with the record (purge, erasure, retention); its id may then stay in the list (the screen shows only
--    files that exist).
-- 4. A stored file follows its email when a conversion or a merge moves the email to another lead or contact (AFTER UPDATE
--    trigger email_messages_attachment_files_follow, app.email_attachment_files_follow, WA-05's rule), so purging the
--    converted or merged-away lead never takes it. A BCC entry's files move with the entry (merge_move_links moves both).
-- 5. pg_cron crm-email-attachments-sweep (app.sweep_email_attachments, hourly) ends rows still pending past the window
--    (`expired`); a pending row whose email or entry goes away takes its path to the orphan cleanup (BEFORE DELETE trigger).
-- New check constraints on email_messages are added NOT VALID here and validated in 021551 (RVW-136). No destructive
-- statement, no row removal; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The email's stored files and what was not kept (server only; clients read them through the table's select grant)
-- ----------------------------------------------------------------------------
alter table public.email_messages add column if not exists attachment_file_ids uuid[] not null default '{}';
alter table public.email_messages add column if not exists attachments_not_stored jsonb not null default '{}'::jsonb;
alter table public.email_messages drop constraint if exists email_messages_attachment_files;
alter table public.email_messages add constraint email_messages_attachment_files
  check (cardinality(attachment_file_ids) <= 1000 and array_position(attachment_file_ids, null) is null) not valid;
alter table public.email_messages drop constraint if exists email_messages_attachments_not_stored;
alter table public.email_messages add constraint email_messages_attachments_not_stored
  check (jsonb_typeof(attachments_not_stored) = 'object') not valid;

-- ----------------------------------------------------------------------------
-- The attachment rows (schema app: RLS on, no grants; ids, a cleaned name, the declared type and size, codes)
-- ----------------------------------------------------------------------------
create table if not exists app.email_attachments (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  -- the kept email (CAP-14, EML-04) or the first BCC entry (EML-03): exactly one
  message_id      uuid,
  activity_id     uuid,
  position        integer not null check (position between 0 and 999),
  file_name       text not null check (char_length(file_name) between 1 and 200),
  -- the email's sender was proven (BCC, or an EML-04 reply the provider aligned; never a CAP-14 leads- email); unproven
  -- mail has the lower daily byte caps
  sender_proven   boolean not null default true,
  declared_mime   text check (declared_mime is null or char_length(declared_mime) between 1 and 121),
  declared_size   bigint,
  upload_path     text,
  state           text not null check (state in ('pending', 'stored', 'not_stored')),
  code            text check (code is null or code in ('too_many', 'type', 'size', 'daily_limit', 'quota', 'record_gone',
                                                       'feature_off', 'provider', 'unavailable', 'expired')),
  file_id         uuid,
  created_at      timestamptz not null default now(),
  done_at         timestamptz,
  constraint email_attachments_one_parent check (num_nonnulls(message_id, activity_id) = 1),
  constraint email_attachments_state_shape check (
    (state = 'pending' and code is null and upload_path is not null)
    or (state = 'stored' and code is null)
    or (state = 'not_stored' and code is not null)),
  constraint email_attachments_message_fk foreign key (organization_id, message_id)
    references public.messages (organization_id, id) on delete cascade,
  constraint email_attachments_activity_fk foreign key (organization_id, activity_id)
    references public.activities (organization_id, id) on delete cascade,
  constraint email_attachments_file_fk foreign key (organization_id, file_id)
    references public.files (organization_id, id) on delete set null (file_id)
);
create index if not exists email_attachments_message_idx on app.email_attachments (organization_id, message_id);
create index if not exists email_attachments_activity_idx on app.email_attachments (organization_id, activity_id);
create index if not exists email_attachments_file_idx on app.email_attachments (organization_id, file_id);
create index if not exists email_attachments_day_idx on app.email_attachments (organization_id, created_at);
create index if not exists email_attachments_pending_idx on app.email_attachments (created_at) where state = 'pending';
alter table app.email_attachments enable row level security;
revoke all on app.email_attachments from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Closed limits and the file's name
-- ----------------------------------------------------------------------------
create or replace function app.email_attachments_per_email() returns integer
language sql immutable
set search_path = ''
as $$ select 10 $$;
revoke all on function app.email_attachments_per_email() from public, anon, authenticated, service_role;

create or replace function app.email_attachments_daily_limit() returns integer
language sql immutable
set search_path = ''
as $$ select 500 $$;
revoke all on function app.email_attachments_daily_limit() from public, anon, authenticated, service_role;

-- the daily byte caps (independent review, MEDIUM): kept or pending attachments a business a UTC day, those of mail whose
-- sender is not proven, and the largest file of such mail. A transaction may only lower each (its own setting, as
-- app.webhook_pending_max), never raise it.
create or replace function app.email_attachments_daily_bytes(out total bigint, out unproven bigint, out unproven_file bigint)
language sql stable
set search_path = ''
as $$
  select
    case when coalesce(current_setting('app.email_attachments_daily_bytes', true), '') ~ '^[0-9]{1,12}$'
         then least(current_setting('app.email_attachments_daily_bytes', true)::bigint, 524288000) else 524288000 end,
    case when coalesce(current_setting('app.email_attachments_unproven_bytes', true), '') ~ '^[0-9]{1,12}$'
         then least(current_setting('app.email_attachments_unproven_bytes', true)::bigint, 104857600) else 104857600 end,
    case when coalesce(current_setting('app.email_attachments_unproven_file_bytes', true), '') ~ '^[0-9]{1,12}$'
         then least(current_setting('app.email_attachments_unproven_file_bytes', true)::bigint, 5242880) else 5242880 end
$$;
revoke all on function app.email_attachments_daily_bytes() from public, anon, authenticated, service_role;

-- a record file's own bound (app.file_upload_problem)
create or replace function app.email_attachment_max_bytes() returns bigint
language sql immutable
set search_path = ''
as $$ select 26214400::bigint $$;
revoke all on function app.email_attachment_max_bytes() from public, anon, authenticated, service_role;

-- the webhook records an upload within this time of the row; later the sweep ends it
create or replace function app.email_attachment_window() returns interval
language sql immutable
set search_path = ''
as $$ select interval '15 minutes' $$;
revoke all on function app.email_attachment_window() from public, anon, authenticated, service_role;

-- the file's name: the sender's name without a path, control, bidi or invisible characters, at most 200; else
-- "קובץ מצורף <n>" with the type's extension
create or replace function app.email_attachment_name(p_declared text, p_mime text, p_n integer) returns text
language sql immutable
set search_path = ''
as $$
  select coalesce(
    nullif(btrim(left(regexp_replace(regexp_replace(regexp_replace(coalesce(p_declared, ''), '^.*[/\\]', ''),
                                                    '[[:cntrl:]]', '', 'g'),
                                     app.signup_invisible_class(), '', 'g'), 200)), ''),
    'קובץ מצורף ' || greatest(1, coalesce(p_n, 1))::text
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
revoke all on function app.email_attachment_name(text, text, integer) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- What was not kept, counted on the email (a BCC entry keeps only its files)
-- ----------------------------------------------------------------------------
create or replace function app.email_attachment_count_skip(p_org uuid, p_message uuid, p_code text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if p_message is null or p_code is null then
    return;
  end if;
  update public.email_messages e
     set attachments_not_stored = jsonb_set(e.attachments_not_stored, array[p_code],
                                            to_jsonb(coalesce((e.attachments_not_stored ->> p_code)::integer, 0) + 1))
   where e.organization_id = p_org and e.message_id = p_message;
end;
$$;
revoke all on function app.email_attachment_count_skip(uuid, uuid, text) from public, anon, authenticated, service_role;

-- ending a pending row: not stored with its code, the email's count, and an unused path to the orphan cleanup
create or replace function app.email_attachment_end(p_row uuid, p_code text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row app.email_attachments;
begin
  update app.email_attachments a set state = 'not_stored', code = p_code, done_at = now()
   where a.id = p_row and a.state = 'pending'
  returning * into v_row;
  if v_row.id is null then
    return;
  end if;
  if v_row.upload_path is not null then
    perform app.quote_pdf_abandon(v_row.organization_id, v_row.upload_path);
  end if;
  perform app.email_attachment_count_skip(v_row.organization_id, v_row.message_id, p_code);
end;
$$;
revoke all on function app.email_attachment_end(uuid, text) from public, anon, authenticated, service_role;

-- a pending row whose email or entry goes away (purge, erasure, the business deleted) takes its path to the orphan cleanup
create or replace function app.email_attachment_row_gone() returns trigger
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
revoke all on function app.email_attachment_row_gone() from public, anon, authenticated, service_role;

create or replace trigger email_attachments_row_gone
  before delete on app.email_attachments
  for each row
  when (old.state = 'pending' and old.upload_path is not null)
  execute function app.email_attachment_row_gone();

-- ----------------------------------------------------------------------------
-- The arrival step (called only by public.email_inbound, after the email or the first BCC entry is stored)
-- ----------------------------------------------------------------------------
create or replace function app.email_attachments_note(p_org uuid, p_message uuid, p_activity uuid, p_items jsonb,
                                                      p_proven boolean) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_items jsonb;
  v_item jsonb;
  v_i integer := 0;
  v_today integer;
  v_bytes bigint;
  v_unproven_bytes bigint;
  v_caps record;
  v_proven boolean := coalesce(p_proven, false);
  v_mime text;
  v_size bigint;
  v_code text;
  v_path text;
  v_row uuid;
  v_out jsonb := '[]'::jsonb;
  v_state text;
begin
  if p_org is null or num_nonnulls(p_message, p_activity) <> 1 or jsonb_typeof(p_items) is distinct from 'array' then
    return '[]'::jsonb;
  end if;
  begin
    -- at most 50 listed items are judged and kept as rows; a longer list is cut (the email's count says how many came)
    select coalesce(jsonb_agg(x order by n), '[]'::jsonb) into v_items
      from jsonb_array_elements(p_items) with ordinality as t(x, n) where n <= 50;
    -- one lock per business and day's counts, so two emails at once cannot both pass the caps
    perform pg_advisory_xact_lock(hashtextextended('email_attachments_day:' || p_org::text, 0));
    select count(*), coalesce(sum(a.declared_size), 0), coalesce(sum(a.declared_size) filter (where not a.sender_proven), 0)
      into v_today, v_bytes, v_unproven_bytes
      from app.email_attachments a
     where a.organization_id = p_org and a.state in ('pending', 'stored')
       and a.created_at >= (date_trunc('day', now() at time zone 'UTC') at time zone 'UTC');
    select * into v_caps from app.email_attachments_daily_bytes();
    for v_item in select x from jsonb_array_elements(v_items) x loop
      v_i := v_i + 1;
      v_code := null;
      v_mime := null;
      v_size := null;
      if jsonb_typeof(v_item) = 'object' then
        v_mime := app.whatsapp_media_mime(v_item ->> 'content_type');
        v_size := case when jsonb_typeof(v_item -> 'size') = 'number' and (v_item ->> 'size') ~ '^[0-9]{1,15}$'
                       then (v_item ->> 'size')::bigint end;
      end if;
      if v_i > app.email_attachments_per_email() then
        v_code := 'too_many';
      elsif v_mime is null or not (v_mime = any (app.file_allowed_types())) then
        v_code := 'type';
      elsif v_size is null or v_size < 1 or v_size > app.email_attachment_max_bytes()
            or (not v_proven and v_size > v_caps.unproven_file) then
        v_code := 'size';
      elsif v_today >= app.email_attachments_daily_limit() or v_bytes + v_size > v_caps.total
            or (not v_proven and v_unproven_bytes + v_size > v_caps.unproven) then
        v_code := 'daily_limit';
      elsif not app.files_quota_ok(p_org, v_size) then
        v_code := 'quota';
      end if;
      v_path := case when v_code is null then p_org::text || '/' || gen_random_uuid()::text end;
      insert into app.email_attachments (organization_id, message_id, activity_id, position, file_name, sender_proven,
                                         declared_mime, declared_size, upload_path, state, code, done_at)
      values (p_org, p_message, p_activity, v_i - 1,
              app.email_attachment_name(case when jsonb_typeof(v_item -> 'filename') = 'string' then v_item ->> 'filename' end,
                                        v_mime, v_i),
              v_proven, v_mime, case when v_size between 0 and 1000000000000 then v_size end, v_path,
              case when v_code is null then 'pending' else 'not_stored' end, v_code,
              case when v_code is not null then now() end)
      returning id into v_row;
      if v_code is null then
        v_today := v_today + 1;
        v_bytes := v_bytes + v_size;
        if not v_proven then
          v_unproven_bytes := v_unproven_bytes + v_size;
        end if;
        v_out := v_out || jsonb_build_array(jsonb_build_object('index', v_i - 1, 'id', v_row, 'path', v_path));
      else
        perform app.email_attachment_count_skip(p_org, p_message, v_code);
      end if;
    end loop;
    return v_out;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    -- a lock conflict fails the email, so the provider posts it again; anything else keeps the email without its files
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'inbound email attachments not noted (%): %', p_org, v_state;
    return '[]'::jsonb;
  end;
end;
$$;
revoke all on function app.email_attachments_note(uuid, uuid, uuid, jsonb, boolean) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The webhook's record call (service_role): keep the uploaded object as a record file, or end the row
-- ----------------------------------------------------------------------------
create or replace function public.email_attachment_record(p_attachment uuid, p_outcome text, p_code text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row app.email_attachments;
  v_obj record;
  v_lead uuid;
  v_contact uuid;
  v_code text;
  v_id uuid;
begin
  if p_attachment is null then
    return jsonb_build_object('refused', 'invalid');
  end if;
  select * into v_row from app.email_attachments a where a.id = p_attachment for update;
  if v_row.id is null then
    -- the email or entry went away (its record purged or erased): its path was queued then
    return jsonb_build_object('status', 'gone');
  end if;
  if v_row.state <> 'pending' then
    return jsonb_build_object('status', 'finished');
  end if;
  if v_row.created_at < now() - app.email_attachment_window() then
    perform app.email_attachment_end(v_row.id, 'expired');
    return jsonb_build_object('status', 'not_stored', 'code', 'expired');
  end if;

  if p_outcome = 'not_stored' then
    v_code := case when p_code in ('size', 'provider', 'unavailable') then p_code else 'provider' end;
    perform app.email_attachment_end(v_row.id, v_code);
    return jsonb_build_object('status', 'not_stored', 'code', v_code);
  elsif p_outcome is distinct from 'uploaded' then
    return jsonb_build_object('refused', 'invalid');
  end if;

  -- uploaded: the object at the row's path, exactly as declared
  select * into v_obj from app.record_file_object(v_row.upload_path);
  if not coalesce(v_obj.present, false) then
    v_code := 'provider';
  elsif v_row.declared_mime is null or not (v_row.declared_mime = any (app.file_allowed_types()))
        or v_obj.mimetype is distinct from v_row.declared_mime then
    v_code := 'type';
  elsif v_row.declared_size is null or v_row.declared_size < 1 or v_row.declared_size > app.email_attachment_max_bytes()
        or v_obj.size is distinct from v_row.declared_size then
    v_code := 'size';
  elsif not coalesce(app.org_has_feature(v_row.organization_id, 'email_inbound'), false)
        or not coalesce(app.org_takes_leads(v_row.organization_id), false) then
    v_code := 'feature_off';
  end if;
  if v_code is null then
    -- the record the email or entry belongs to NOW (a conversion or a merge may have moved it)
    if v_row.message_id is not null then
      select e.lead_id, e.contact_id into v_lead, v_contact from public.email_messages e
       where e.organization_id = v_row.organization_id and e.message_id = v_row.message_id
       for update;
    else
      select a.lead_id, a.contact_id into v_lead, v_contact from public.activities a
       where a.organization_id = v_row.organization_id and a.id = v_row.activity_id
       for share;
    end if;
    if num_nonnulls(v_lead, v_contact) <> 1
       or (v_lead is not null and not exists (select 1 from public.leads l
                                               where l.organization_id = v_row.organization_id and l.id = v_lead
                                                 and l.deleted_at is null))
       or (v_contact is not null and not exists (select 1 from public.contacts c
                                                  where c.organization_id = v_row.organization_id and c.id = v_contact
                                                    and c.deleted_at is null)) then
      v_code := 'record_gone';
    end if;
  end if;
  if v_code is null then
    -- the quota, under files_before_insert's own lock
    perform pg_advisory_xact_lock(hashtextextended('files_quota:' || v_row.organization_id::text, 0));
    if not app.files_quota_ok(v_row.organization_id, v_row.declared_size) then
      v_code := 'quota';
    end if;
  end if;
  if v_code is not null then
    perform app.email_attachment_end(v_row.id, v_code);
    return jsonb_build_object('status', 'not_stored', 'code', v_code);
  end if;

  -- a record file of that record (a BCC entry's: also of the entry); the row's path is <org>/<id> (files_before_insert), so
  -- the id is the path's; no uploader (the server), confirmed
  v_id := substr(v_row.upload_path, length(v_row.organization_id::text) + 2)::uuid;
  insert into public.files (id, organization_id, lead_id, contact_id, activity_id, name, mime_type, size_bytes)
  values (v_id, v_row.organization_id, v_lead, v_contact, v_row.activity_id, v_row.file_name, v_row.declared_mime,
          v_row.declared_size);
  update public.files f set upload_checked_at = now() where f.organization_id = v_row.organization_id and f.id = v_id;
  update app.email_attachments a set state = 'stored', code = null, file_id = v_id, done_at = now() where a.id = v_row.id;
  if v_row.message_id is not null then
    update public.email_messages e set attachment_file_ids = array_append(e.attachment_file_ids, v_id)
     where e.organization_id = v_row.organization_id and e.message_id = v_row.message_id;
  end if;
  return jsonb_build_object('status', 'stored');
end;
$$;
revoke all on function public.email_attachment_record(uuid, text, text) from public, anon, authenticated;
grant execute on function public.email_attachment_record(uuid, text, text) to service_role;

-- ----------------------------------------------------------------------------
-- A stored file follows its email to another lead or contact (WA-05's rule, app.whatsapp_media_file_follow)
-- ----------------------------------------------------------------------------
create or replace function app.email_attachment_files_follow() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if cardinality(new.attachment_file_ids) = 0 or (new.lead_id is null and new.contact_id is null) then
    return null;
  end if;
  update public.files f set lead_id = new.lead_id, contact_id = new.contact_id
   where f.organization_id = new.organization_id and f.id = any (new.attachment_file_ids) and f.activity_id is null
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
revoke all on function app.email_attachment_files_follow() from public, anon, authenticated, service_role;

create or replace trigger email_messages_attachment_files_follow
  after update of lead_id, contact_id on public.email_messages
  for each row
  when (cardinality(new.attachment_file_ids) > 0
        and (old.lead_id is distinct from new.lead_id or old.contact_id is distinct from new.contact_id))
  execute function app.email_attachment_files_follow();

-- ----------------------------------------------------------------------------
-- The sweep: a row still pending past the window ends not stored
-- ----------------------------------------------------------------------------
create or replace function app.sweep_email_attachments() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_n integer := 0;
begin
  for v_id in
    select a.id from app.email_attachments a
     where a.state = 'pending' and a.created_at < now() - app.email_attachment_window()
     order by a.created_at
     limit 1000
     for update skip locked
  loop
    perform app.email_attachment_end(v_id, 'expired');
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.sweep_email_attachments() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-email-attachments-sweep', '17 * * * *', 'select app.sweep_email_attachments();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- public.email_inbound: 021548's body plus the attachments (the first BCC entry kept, app.email_attachments_note called
-- once after the email is stored, its answer handed back as `uploads` when not empty)
-- ----------------------------------------------------------------------------
create or replace function public.email_inbound(p_provider text, p_local_part text, p_email jsonb, p_sender_aligned boolean)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_local text := lower(btrim(coalesce(p_local_part, '')));
  v_aligned boolean := coalesce(p_sender_aligned, false);
  v_provider text;
  v_route record;
  v_id text;
  v_from text;
  v_from_name text;
  v_reply text;
  v_reply_name text;
  v_sender text;
  v_name text;
  v_subject text;
  v_text text;
  v_at timestamptz;
  v_attachments integer;
  v_addresses text[];
  v_token text;
  v_result jsonb;
  v_lead uuid;
  v_contact uuid;
  v_message uuid;
  v_user_email text;
  v_rec record;
  v_entries integer := 0;
  v_n integer;
  v_state text;
  v_hint text;
  v_status text;
  -- the attachments (021550): the first BCC entry, and the uploads the webhook is handed
  v_activity uuid;
  v_first_activity uuid;
  v_uploads jsonb := '[]'::jsonb;
begin
  if p_provider is null or p_provider !~ '^[a-z0-9_-]{1,30}$' then
    return jsonb_build_object('status', 'refused', 'reason', 'provider');
  end if;
  v_provider := p_provider || '_inbound';
  if jsonb_typeof(p_email) is distinct from 'object' then
    return jsonb_build_object('status', 'refused', 'reason', 'input');
  end if;
  v_id := btrim(coalesce(p_email ->> 'id', ''));
  if v_id !~ '^[!-~]{1,200}$' then
    return jsonb_build_object('status', 'refused', 'reason', 'input');
  end if;
  -- the limits are taken before this call by public.email_inbound_rate_take, in its own short transaction

  select * into v_route from app.email_inbound_route(v_local) limit 1;
  if v_route.organization_id is null or not v_route.active then
    -- one counter for the whole platform (counts only)
    perform app.email_inbound_unknown_note();
    return jsonb_build_object('status', 'unknown_address');
  end if;

  -- CAP-14's switch: while it is off a leads- address takes nothing (counted)
  if v_route.kind = 'intake' and not app.email_lead_intake_on() then
    perform app.email_inbound_drop_note(v_route.organization_id, 'intake_closed');
    return jsonb_build_object('status', 'intake_closed');
  end if;

  -- the plan key and the business's state
  if not app.org_has_feature(v_route.organization_id, 'email_inbound')
     or (v_route.kind = 'intake' and not app.org_takes_leads(v_route.organization_id))
     or (v_route.kind <> 'intake' and not app.org_writable(v_route.organization_id)) then
    perform app.email_inbound_drop_note(v_route.organization_id, 'not_taken');
    return jsonb_build_object('status', 'not_taken');
  end if;

  -- EML-03: a BCC entry is written as the person, so its From must be proven (a From header alone is forgeable)
  if v_route.kind = 'bcc' and not v_aligned then
    perform app.email_inbound_drop_note(v_route.organization_id, 'unverified');
    return jsonb_build_object('status', 'unverified_sender');
  end if;

  v_from := app.email_inbound_address(p_email #> '{from,address}');
  v_from_name := app.email_inbound_line(p_email #> '{from,name}', 200);
  v_reply := app.email_inbound_address(p_email #> '{reply_to,address}');
  v_reply_name := app.email_inbound_line(p_email #> '{reply_to,name}', 200);
  v_subject := app.email_inbound_line(p_email -> 'subject', 255);
  v_text := app.email_inbound_text(p_email -> 'text', 20000);
  v_attachments := case when jsonb_typeof(p_email -> 'attachments') = 'number'
                        then least(1000::numeric, greatest(0::numeric, floor((p_email ->> 'attachments')::numeric)))::integer
                        else 0 end;
  v_at := app.email_inbound_time(p_email ->> 'date');

  begin
    -- once per business, provider, message and address (inside the block: a failed attempt can be tried again)
    insert into app.email_inbound_seen (organization_id, provider, provider_message_id, local_part)
    values (v_route.organization_id, v_provider, v_id, v_local)
    on conflict do nothing;
    get diagnostics v_n = row_count;
    if v_n = 0 then
      return jsonb_build_object('status', 'duplicate');
    end if;

    if v_route.kind = 'intake' then
      -- CAP-14: the sender is the Reply-To address when present (a forwarded inquiry), else From
      v_sender := coalesce(v_reply, v_from);
      v_name := case when v_reply is not null then v_reply_name else v_from_name end;
      if v_sender is null then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      -- the sender counts as proven only when it IS the aligned From address: no Reply-To, or a Reply-To equal to From
      -- (alignment proves the From domain, never a Reply-To); otherwise unaligned for the attach decision and the record
      v_aligned := v_aligned and v_from is not null and (v_reply is null or v_reply = v_from);
      v_token := app.email_intake_form(v_route.organization_id);
      if v_aligned then
        v_result := public.intake_submit(v_token, 'email',
                      jsonb_strip_nulls(jsonb_build_object(
                        'full_name', v_name,
                        'email', v_sender,
                        'message', nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''))),
                      null, 'email-inbound', false);
      else
        -- an unproven sender never attaches anything to an EXISTING lead or contact. Intake runs once with the text; when
        -- it answers 'duplicate' (its repeat path matched a record) that attempt is undone and intake runs again with no
        -- message, so the existing record gets only a bare inquiry entry and no text of the sender's
        begin
          v_result := public.intake_submit(v_token, 'email',
                        jsonb_strip_nulls(jsonb_build_object(
                          'full_name', v_name,
                          'email', v_sender,
                          'message', nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''))),
                        null, 'email-inbound', false);
          if v_result ->> 'status' = 'duplicate' then
            raise exception 'email intake again' using errcode = 'P0001', hint = 'email:bare_inquiry';
          end if;
        exception when others then
          get stacked diagnostics v_hint = pg_exception_hint;
          if v_hint is distinct from 'email:bare_inquiry' then
            raise;
          end if;
          v_result := public.intake_submit(v_token, 'email',
                        jsonb_strip_nulls(jsonb_build_object('full_name', v_name, 'email', v_sender)),
                        null, 'email-inbound', false);
          return jsonb_build_object('status', 'stored');
        end;
      end if;
      if v_result ->> 'contact_id' ~ '^[0-9a-f-]{36}$' then
        v_contact := (v_result ->> 'contact_id')::uuid;
      elsif v_result ->> 'lead_id' ~ '^[0-9a-f-]{36}$' then
        v_lead := (v_result ->> 'lead_id')::uuid;
      else
        raise exception 'email entry not stored' using errcode = 'P0001', hint = 'email:failed';
      end if;
      -- a record in the bin that intake answered gets nothing
      if (v_contact is not null and exists (select 1 from public.contacts c where c.organization_id = v_route.organization_id
                                               and c.id = v_contact and c.deleted_at is not null))
         or (v_contact is null and exists (select 1 from public.leads l where l.organization_id = v_route.organization_id
                                              and l.id = v_lead and l.deleted_at is not null)) then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
    elsif v_route.kind = 'reply' then
      -- EML-04: the record of the sent email's message row (it moves with conversions and merges)
      select m.lead_id, m.contact_id into v_lead, v_contact from public.messages m
       where m.organization_id = v_route.organization_id and m.job_id = v_route.job_id
         and m.channel = 'email' and m.direction = 'outbound';
      if v_lead is null and v_contact is null then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      if (v_contact is not null and not exists (select 1 from public.contacts c where c.organization_id = v_route.organization_id
                                                  and c.id = v_contact and c.deleted_at is null))
         or (v_lead is not null and not exists (select 1 from public.leads l where l.organization_id = v_route.organization_id
                                                  and l.id = v_lead and l.deleted_at is null)) then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
    else
      -- EML-03: only the person's own sent mail (From = their sign-in address, proven above), only while an active
      -- non-viewer member
      if not exists (select 1 from public.memberships m
                      where m.organization_id = v_route.organization_id and m.user_id = v_route.user_id
                        and m.status = 'active' and m.role <> 'viewer') then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      select lower(btrim(u.email)) into v_user_email from auth.users u where u.id = v_route.user_id;
      if v_from is null or v_user_email is null or v_from <> v_user_email then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      select coalesce(array_agg(distinct a), '{}') into v_addresses
        from (select app.email_inbound_address(x) as a
                from jsonb_array_elements(
                       case when jsonb_typeof(p_email -> 'to') = 'array' then p_email -> 'to' else '[]'::jsonb end
                       || case when jsonb_typeof(p_email -> 'cc') = 'array' then p_email -> 'cc' else '[]'::jsonb end) x
               limit 100) y
       where a is not null and a <> v_user_email;
      if cardinality(v_addresses) = 0 then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      for v_rec in
        select r.lead_id, r.contact_id from (
          select l.id as lead_id, null::uuid as contact_id, l.created_at from public.leads l
           where l.organization_id = v_route.organization_id and l.deleted_at is null and l.converted_at is null
             and lower(btrim(l.email)) = any (v_addresses)
          union
          select null::uuid, c.id, c.created_at from public.contacts c
           where c.organization_id = v_route.organization_id and c.deleted_at is null
             and (lower(btrim(c.email)) = any (v_addresses)
                  or c.id in (select ch.contact_id from public.contact_channels ch
                               where ch.organization_id = v_route.organization_id and ch.kind = 'email'
                                 and lower(btrim(ch.value)) = any (v_addresses)))
        ) r
        order by r.created_at desc, coalesce(r.lead_id, r.contact_id)
        limit 50
      loop
        exit when v_entries >= 20;
        -- a person's write on the record: only where the person may EDIT it (the edit rule, an edit share, the PRM-03
        -- edit scope)
        continue when not app.email_bcc_edit_ok(v_route.organization_id, v_rec.lead_id, v_rec.contact_id, v_route.user_id);
        insert into public.activities (organization_id, type, lead_id, contact_id, body, metadata, occurred_at, created_by)
        values (v_route.organization_id, 'email', v_rec.lead_id, v_rec.contact_id,
                left(app.ai_step_mention_plain(coalesce(
                  nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''), '(אימייל בלי תוכן)')), 10000),
                jsonb_build_object('kind', 'email_bcc', 'attachments', v_attachments),
                v_at, v_route.user_id)
        returning id into v_activity;
        v_first_activity := coalesce(v_first_activity, v_activity);
        v_entries := v_entries + 1;
      end loop;
      if v_entries = 0 then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      -- 021550: the attachments are kept once, as files of the first entry (the newest matching record), never per entry
      v_uploads := app.email_attachments_note(v_route.organization_id, null, v_first_activity, p_email -> 'attachment_files', true);
      if jsonb_array_length(v_uploads) > 0 then
        return jsonb_build_object('status', 'stored', 'entries', v_entries, 'uploads', v_uploads);
      end if;
      return jsonb_build_object('status', 'stored', 'entries', v_entries);
    end if;

    -- intake and reply: the email as an inbound message of the record, with its text and the sender's verdict
    insert into public.messages (organization_id, lead_id, contact_id, channel, direction, status, provider,
                                 provider_message_id, occurred_at)
    values (v_route.organization_id, case when v_contact is null then v_lead end, v_contact, 'email', 'inbound', 'received',
            v_provider, v_id, v_at)
    on conflict on constraint messages_provider_unique do nothing
    returning id into v_message;
    if v_message is null then
      -- the same provider message is already kept (another of our addresses took it): undo this attempt, keep nothing
      raise exception 'email already kept' using errcode = 'P0001', hint = 'email:duplicate';
    end if;
    insert into public.email_messages (organization_id, message_id, lead_id, contact_id, direction, subject, body,
                                       attachment_count, sender_verified, occurred_at)
    values (v_route.organization_id, v_message, case when v_contact is null then v_lead end, v_contact, 'inbound',
            v_subject, v_text, v_attachments, v_aligned, v_at);
    if v_route.kind = 'reply' then
      -- owner (783) א: the reply also goes to the person's own mailbox (its own exception block; counted when nobody)
      perform app.email_reply_forward_queue(v_route.organization_id, v_message, v_route.job_id,
                                            encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex'));
    end if;
    -- 021550: the attachments, as files of the record the message is kept on (the webhook uploads, then records each)
    -- delta review: a CAP-14 (leads-) email is never proven for the byte caps, whatever its alignment (any stranger's
    -- mailbox passes DMARC); an EML-04 reply is proven by the provider's raw DMARC verdict, since the reply token already
    -- limits who can write there
    v_uploads := app.email_attachments_note(v_route.organization_id, v_message, null, p_email -> 'attachment_files',
                                            v_route.kind = 'reply' and v_aligned);
    if jsonb_array_length(v_uploads) > 0 then
      return jsonb_build_object('status', 'stored', 'uploads', v_uploads);
    end if;
    return jsonb_build_object('status', 'stored');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    if v_hint = 'email:duplicate' then
      return jsonb_build_object('status', 'duplicate');
    elsif v_hint = 'rate_limited' or v_state in ('40P01', '40001', '55P03') then
      v_status := 'retry';
    elsif v_hint = 'email:refused' then
      v_status := 'refused';
    elsif v_hint = 'email:ignored' then
      v_status := 'ignored';
    else
      v_status := 'failed';
      raise warning 'inbound email not stored (%): %', v_route.organization_id, v_state;
    end if;
  end;
  if v_status <> 'retry' then
    perform app.email_inbound_drop_note(v_route.organization_id, v_status);
  end if;
  return jsonb_build_object('status', v_status);
end;
$$;
revoke all on function public.email_inbound(text, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.email_inbound(text, text, jsonb, boolean) to service_role;
-- lead intake's exception to the server role's 8 seconds (owner (660) א)
alter function public.email_inbound(text, text, jsonb, boolean) set statement_timeout = '60s';
