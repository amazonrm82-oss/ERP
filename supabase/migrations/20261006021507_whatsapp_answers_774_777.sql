-- =============================================================================
-- WhatsApp follow-ups: owner's answers (774) ב, (775) ב, (776) ב, (777) א of 15 December 2026
-- =============================================================================
-- (774) ב: a business that moves its punch card notice message template (message_templates.notice_kind punch_card_low |
--   punch_card_expiry) to channel whatsapp is told ONCE (per business and template): a `system` notice to the active owners
--   and admins that the template is no longer used, and that a punch card notice goes on WhatsApp only through a Cloud
--   template Meta approved and the business marked (link to the WhatsApp settings page, entity_type
--   'whatsapp_cloud_templates', the id is the business). Review: when no other active SMS or email template of the same kind
--   (not English-only) is left, the notice says that this kind of notice reaches no customer until there is one, or an
--   approved WhatsApp template. The template is never changed back. AFTER UPDATE OF channel trigger
--   message_templates_zz_punch_card_whatsapp (app.punch_card_template_whatsapp_notice, definer, no grants); kept in
--   app.punch_card_template_whatsapp_notices (RLS on, no grants, cascades with the business); never fails the person's
--   write (its own exception block; 40P01/40001/55P03 re-raised).
-- (775) ב: an automatic punch card notice queued on WhatsApp (app.whatsapp_sends.automatic = 'punch_card', the only
--   automatic chooser that picks WhatsApp) and then refused after queueing goes, ONCE, to the next channel by the same rule
--   the first choice uses (app.punch_card_notice_template: the preferred channel, then SMS, then email; never WhatsApp, so a
--   fallback never loops). Only for a refusal that is WhatsApp's own (app.punch_card_whatsapp_fallback_codes(): the wallet
--   ran out for 24 hours, no price, the template no longer approved or marked, the connection gone, the plan key, no phone
--   or a changed phone, a token that cannot be read). A consent or block refusal (consent_blocked, consent_suppressed,
--   consent_unknown, consent_missing), or any other refusal (record gone, card changed, the switch off, the business closed,
--   the event passed, a cancel by the owners), never falls back: a block of the number is never bypassed, and the
--   fallback's own job judges consent on its channel as today. A job that may have reached the provider (status dead with a
--   provider, a lease that ran out) never falls back. The card, the key, the switch, the business and the event are judged
--   again before the new job is queued; the new job carries the first one's event_at. Review: a send charged on any lease
--   (charged_at, even if given back) may have reached Meta = 'maybe_sent', no fallback; a WhatsApp block of the contact's
--   number now (app.consent_service_blocked, null = blocked) = 'blocked'; a lock conflict is tried on a later run. Once per original job:
--   app.punch_card_whatsapp_fallbacks (job id primary key, outcome; RLS on, no grants). Run by
--   app.run_punch_card_whatsapp_fallbacks (jobs ended in the last 3 days, oldest first, 200 a run, each in its own block).
-- (776) ב: a business with the plan keys punch_cards and whatsapp_inbox gets two DRAFT WhatsApp Cloud templates
--   (app.punch_card_whatsapp_draft_texts() = PUNCH_CARD_WHATSAPP_DRAFTS in src/features/whatsapp/cloud/punch-card-drafts.ts:
--   utility, Hebrew, fixed names punch_card_low / punch_card_expiry, {{1}} first name, {{2}} card name, {{3}} entries left or
--   the last day; wording 'pc-wa-draft-1'), marked punch_card_kind low | expiry, status draft: the business submits them to
--   Meta itself. Once per business and kind (app.punch_card_whatsapp_draft_seeds, RLS on, no grants): a kind the business
--   already marked in Hebrew, or a name it already holds, is recorded 'exists' and nothing is written; a business at the
--   100-template cap gets nothing and is tried again on a later day (app.punch_card_whatsapp_draft_orgs, once a day).
-- (777) א: voice notes and videos are record files: audio and video types join app.file_allowed_types() (= ALLOWED_TYPES in
--   src/features/files/types.ts) and the bucket record-files. Every file, audio and video included, stays at 25 MB at most
--   (app.file_upload_problem, the bucket's file_size_limit, WA-05's record: unchanged); WA-05 now stores them.
-- pg_cron crm-punch-card-whatsapp-upkeep ('25 0-4,6-23 * * *', minutes chosen for test 438's spread) runs
-- app.run_punch_card_whatsapp_upkeep(): the drafts, then the fallbacks.
-- No statement starts with drop; nothing is deleted; no escaped code points. Every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- (777) א: the allowed types, audio and video added (keep equal to ALLOWED_TYPES)
-- ----------------------------------------------------------------------------
create or replace function app.file_allowed_types() returns text[]
language sql immutable
set search_path = ''
as $$
  select array[
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'image/heic',
    'text/plain',
    'text/csv',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip',
    'audio/ogg',
    'audio/opus',
    'audio/mpeg',
    'audio/mp4',
    'audio/x-m4a',
    'audio/aac',
    'audio/amr',
    'audio/wav',
    'audio/webm',
    'video/mp4',
    'video/3gpp',
    'video/quicktime',
    'video/webm'
  ]::text[]
$$;
revoke all on function app.file_allowed_types() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'storage' and table_name = 'buckets' and column_name = 'allowed_mime_types') then
    execute 'update storage.buckets set allowed_mime_types = $1 where id = ''record-files'''
      using app.file_allowed_types();
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- (774) ב: the one-time notice when a punch card notice template moves to WhatsApp
-- ----------------------------------------------------------------------------
create table if not exists app.punch_card_template_whatsapp_notices (
  template_id     uuid primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  told_at         timestamptz not null default now()
);
create index if not exists punch_card_template_whatsapp_notices_org_idx
  on app.punch_card_template_whatsapp_notices (organization_id);
alter table app.punch_card_template_whatsapp_notices enable row level security;
revoke all on app.punch_card_template_whatsapp_notices from public, anon, authenticated, service_role;

create or replace function app.punch_card_template_whatsapp_notice() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_state text;
  v_new boolean;
  v_left boolean;
begin
  if new.channel is distinct from 'whatsapp' or old.channel is not distinct from 'whatsapp'
     or new.notice_kind is null or new.notice_kind not in ('punch_card_low', 'punch_card_expiry') then
    return null;
  end if;
  begin
    insert into app.punch_card_template_whatsapp_notices (template_id, organization_id)
    values (new.id, new.organization_id)
    on conflict (template_id) do nothing
    returning true into v_new;
    if coalesce(v_new, false) then
      -- review (2): the wording says what is true: another active SMS or email template of the same kind (not an
      -- English-only one) still carries the notice, or nothing does until one is made or a Cloud template is approved
      v_left := exists (select 1 from public.message_templates t
                         where t.organization_id = new.organization_id and t.id <> new.id and t.is_active
                           and t.message_type = 'punch_card_notice' and t.notice_kind = new.notice_kind
                           and t.channel in ('sms', 'email') and t.locale is distinct from 'en');
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      select new.organization_id, m.user_id, 'system',
             'תבנית הודעת הכרטיסייה לא פעילה',
             'התבנית "' || left(new.name, 80) || '" עברה ל-WhatsApp ולכן לא תישלח. '
               || case when v_left
                       then 'ב-WhatsApp הודעת כרטיסייה יוצאת רק בתבנית ש-Meta אישרה וסומנה להודעות כרטיסייה. '
                            || 'עד אז הלקוחות יקבלו SMS או אימייל.'
                       else 'הודעות כרטיסייה מהסוג הזה לא יישלחו ללקוחות עד שתהיה תבנית SMS או אימייל פעילה, '
                            || 'או תבנית WhatsApp שאושרה ב-Meta.'
                  end,
             'whatsapp_cloud_templates', new.organization_id
        from public.memberships m
       where m.organization_id = new.organization_id and m.status = 'active' and m.role in ('owner', 'admin');
    end if;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'punch card template notice not sent (%): %', new.organization_id, v_state;
  end;
  return null;
end;
$$;
revoke all on function app.punch_card_template_whatsapp_notice() from public, anon, authenticated, service_role;
create or replace trigger message_templates_zz_punch_card_whatsapp after update of channel on public.message_templates
  for each row execute function app.punch_card_template_whatsapp_notice();

-- ----------------------------------------------------------------------------
-- (776) ב: the two DRAFT WhatsApp templates (keep equal to PUNCH_CARD_WHATSAPP_DRAFTS)
-- ----------------------------------------------------------------------------
create or replace function app.punch_card_whatsapp_draft_texts()
returns table(kind text, name text, body text)
language sql immutable
set search_path = ''
as $$
  values
    ('low', 'punch_card_low', 'שלום {{1}}, בכרטיסייה {{2}} {{3}}. לפרטים אפשר לענות להודעה הזו.'),
    ('expiry', 'punch_card_expiry', 'שלום {{1}}, הכרטיסייה {{2}} בתוקף עד {{3}}. לפרטים אפשר לענות להודעה הזו.')
$$;
revoke all on function app.punch_card_whatsapp_draft_texts() from public, anon, authenticated, service_role;

create or replace function app.punch_card_whatsapp_draft_wording() returns text
language sql immutable
set search_path = ''
as $$ select 'pc-wa-draft-1'::text $$;
revoke all on function app.punch_card_whatsapp_draft_wording() from public, anon, authenticated, service_role;

create table if not exists app.punch_card_whatsapp_draft_seeds (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  kind            text not null check (kind in ('low', 'expiry')),
  outcome         text not null check (outcome in ('made', 'exists')),
  template_id     uuid,
  wording_version text,
  seeded_at       timestamptz not null default now(),
  primary key (organization_id, kind)
);
alter table app.punch_card_whatsapp_draft_seeds enable row level security;
revoke all on app.punch_card_whatsapp_draft_seeds from public, anon, authenticated, service_role;

create table if not exists app.punch_card_whatsapp_draft_orgs (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  done            boolean not null default false,
  tried_on        date
);
alter table app.punch_card_whatsapp_draft_orgs enable row level security;
revoke all on app.punch_card_whatsapp_draft_orgs from public, anon, authenticated, service_role;

-- the drafts of one business; answers how many were made. Never overwrites: a kind already marked in Hebrew, or a name the
-- business already holds in Hebrew, is recorded 'exists'; at the cap nothing is recorded (tried again on a later day)
create or replace function app.seed_punch_card_whatsapp_drafts(p_org uuid) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_text record;
  v_id uuid;
  v_made integer := 0;
  v_hint text;
begin
  for v_text in select * from app.punch_card_whatsapp_draft_texts() loop
    if exists (select 1 from app.punch_card_whatsapp_draft_seeds s where s.organization_id = p_org and s.kind = v_text.kind) then
      continue;
    end if;
    if exists (select 1 from public.whatsapp_cloud_templates t
                where t.organization_id = p_org and t.language = 'he'
                  and (t.punch_card_kind = v_text.kind or t.name = v_text.name)) then
      insert into app.punch_card_whatsapp_draft_seeds (organization_id, kind, outcome)
      values (p_org, v_text.kind, 'exists')
      on conflict (organization_id, kind) do nothing;
      continue;
    end if;
    -- the cap of 100 (the guard counts again under its own lock); a full list waits for a later day
    if (select count(*) from public.whatsapp_cloud_templates t where t.organization_id = p_org) >= 100 then
      continue;
    end if;
    begin
      -- the guard makes it a draft with no sender (no session); the mark needs a utility template with 3 variables
      insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body, punch_card_kind)
      values (p_org, v_text.name, 'he', 'utility', v_text.body, v_text.kind)
      returning id into v_id;
    exception when unique_violation then
      insert into app.punch_card_whatsapp_draft_seeds (organization_id, kind, outcome)
      values (p_org, v_text.kind, 'exists')
      on conflict (organization_id, kind) do nothing;
      continue;
    when sqlstate 'P0001' then
      get stacked diagnostics v_hint = pg_exception_hint;
      -- review (8): the cap reached in the meantime is "later"; any other refusal is told in one line (ids and codes)
      if v_hint is distinct from 'whatsapp_cloud_templates:max' then
        raise warning 'punch card WhatsApp draft % not seeded for business %: %', v_text.kind, p_org, coalesce(v_hint, 'P0001');
      end if;
      continue;
    end;
    insert into app.punch_card_whatsapp_draft_seeds (organization_id, kind, outcome, template_id, wording_version)
    values (p_org, v_text.kind, 'made', v_id, app.punch_card_whatsapp_draft_wording())
    on conflict (organization_id, kind) do nothing;
    v_made := v_made + 1;
  end loop;
  return v_made;
end;
$$;
revoke all on function app.seed_punch_card_whatsapp_drafts(uuid) from public, anon, authenticated, service_role;

-- the businesses due: each looked at once a day at most until both kinds are recorded; 200 a run
create or replace function app.run_punch_card_whatsapp_drafts(p_orgs uuid[] default null) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_made integer := 0;
  v_state text;
begin
  for v_org in
    select o.id from public.organizations o
      left join app.punch_card_whatsapp_draft_orgs d on d.organization_id = o.id
     where (p_orgs is null or o.id = any (p_orgs))
       and o.deleted_at is null
       and (d.organization_id is null or (not d.done and d.tried_on is distinct from current_date))
       -- review (7): only an eligible business is looked at (and stamped), so one that gains the keys is reached at once
       and coalesce(app.org_has_feature(o.id, 'punch_cards'), false)
       and coalesce(app.org_has_feature(o.id, 'whatsapp_inbox'), false)
       and coalesce(app.org_writable(o.id), false)
     order by d.tried_on nulls first, o.id
     limit 200
  loop
    begin
      insert into app.punch_card_whatsapp_draft_orgs (organization_id, tried_on) values (v_org, current_date)
      on conflict (organization_id) do update set tried_on = excluded.tried_on;
      v_made := v_made + app.seed_punch_card_whatsapp_drafts(v_org);
      if (select count(*) from app.punch_card_whatsapp_draft_seeds s where s.organization_id = v_org) >= 2 then
        update app.punch_card_whatsapp_draft_orgs d set done = true where d.organization_id = v_org;
      end if;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      raise warning 'punch card WhatsApp drafts not seeded for business %: %', v_org, v_state;
    end;
  end loop;
  return v_made;
end;
$$;
revoke all on function app.run_punch_card_whatsapp_drafts(uuid[]) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- (775) ב: a refused automatic WhatsApp punch card notice goes to the next channel, once
-- ----------------------------------------------------------------------------
create table if not exists app.punch_card_whatsapp_fallbacks (
  job_id          uuid primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  refusal         text,
  outcome         text not null default 'pending'
                  check (outcome in ('pending', 'fell_back', 'blocked', 'not_whatsapp', 'maybe_sent', 'not_needed', 'expired',
                                     'no_channel', 'template_problem', 'failed')),
  fallback_job_id uuid,
  judged_at       timestamptz not null default now()
);
create index if not exists punch_card_whatsapp_fallbacks_org_idx on app.punch_card_whatsapp_fallbacks (organization_id);
alter table app.punch_card_whatsapp_fallbacks enable row level security;
revoke all on app.punch_card_whatsapp_fallbacks from public, anon, authenticated, service_role;

create index if not exists whatsapp_sends_punch_card_idx on app.whatsapp_sends (created_at) where automatic = 'punch_card';

-- the refusals that are WhatsApp's own: the next channel may carry the notice. Consent and block refusals are not here
-- (never bypassed), nor any refusal that says the notice should not go at all
create or replace function app.punch_card_whatsapp_fallback_codes() returns text[]
language sql immutable
set search_path = ''
as $$
  select array['whatsapp_balance_expired', 'no_price', 'template_not_approved', 'template_changed', 'no_number',
               'feature_off', 'no_phone', 'no_address', 'address_changed', 'secret_unreadable']::text[]
$$;
revoke all on function app.punch_card_whatsapp_fallback_codes() from public, anon, authenticated, service_role;

-- the refusal of an ended job: the send check's ('refused:<code>') or the composer's (a dead job that never reached a
-- provider keeps the code); null = not a refusal (done, still running, or it may have reached the provider)
create or replace function app.punch_card_whatsapp_refusal(p_status text, p_last_error text, p_provider text,
                                                          p_provider_error_code text)
returns text
language sql immutable
set search_path = ''
as $$
  select case
    when p_status = 'refused' and p_last_error like 'refused:%' then nullif(substr(p_last_error, 9), '')
    when p_status = 'dead' and p_provider is null and p_last_error like 'refused %' then p_provider_error_code
  end
$$;
revoke all on function app.punch_card_whatsapp_refusal(text, text, text, text) from public, anon, authenticated, service_role;

-- one ended job, judged once (the row is taken first, so two runs never both queue)
create or replace function app.punch_card_whatsapp_fallback_one(p_job uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs%rowtype;
  v_send app.whatsapp_sends%rowtype;
  v_refusal text;
  v_taken boolean;
  v_card public.punch_cards%rowtype;
  v_zone text;
  v_event_at timestamptz;
  v_template uuid;
  v_channel text;
  v_problem text;
  v_new uuid;
  v_outcome text;
  v_phone text;
  v_blocked boolean;
begin
  select * into v_job from app.jobs j where j.id = p_job;
  select * into v_send from app.whatsapp_sends s where s.job_id = p_job;
  if v_job.id is null or v_send.job_id is null or v_send.automatic is distinct from 'punch_card'
     or v_job.status not in ('refused', 'dead') then
    return 'not_ended';
  end if;
  insert into app.punch_card_whatsapp_fallbacks (job_id, organization_id) values (p_job, v_job.organization_id)
  on conflict (job_id) do nothing
  returning true into v_taken;
  if not coalesce(v_taken, false) then
    return 'judged';
  end if;
  v_refusal := app.punch_card_whatsapp_refusal(v_job.status, v_job.last_error, v_job.provider, v_job.provider_error_code);

  <<judge>>
  begin
    if v_refusal is null then
      -- not a refusal: it may have reached Meta (a provider's failure, a lease that ran out); never sent twice
      v_outcome := 'not_whatsapp';
      exit judge;
    end if;
    if not (v_refusal = any (app.punch_card_whatsapp_fallback_codes())) then
      -- a consent or block refusal, or one that says the notice should not go: no fallback
      v_outcome := 'blocked';
      exit judge;
    end if;
    -- review (1): a charge was taken on some lease (even one given back later): that lease's message may have reached
    -- Meta, so the customer may have it; never a second message
    if v_send.charged_at is not null then
      v_outcome := 'maybe_sent';
      exit judge;
    end if;
    v_event_at := case when (v_job.payload ->> 'event_at') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$'
                       then (v_job.payload ->> 'event_at')::timestamptz end;
    if v_event_at is null or v_event_at <= now() then
      v_outcome := 'expired';
      exit judge;
    end if;
    -- PKG-03's sender again: the business, the key, the switch, the card held or paid for by the contact, not past its day
    if not coalesce(app.org_writable(v_job.organization_id), false)
       or not coalesce(app.org_has_feature(v_job.organization_id, 'punch_cards'), false)
       or not coalesce((select s.customer_messages from public.punch_card_alert_settings s
                         where s.organization_id = v_job.organization_id), false) then
      v_outcome := 'not_needed';
      exit judge;
    end if;
    select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_job.organization_id;
    if (v_job.payload ->> 'punch_card_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select * into v_card from public.punch_cards c
       where c.organization_id = v_job.organization_id and c.id = (v_job.payload ->> 'punch_card_id')::uuid;
    end if;
    if v_card.id is null or v_card.status <> 'active' or v_send.contact_id is null
       or (v_card.contact_id is distinct from v_send.contact_id and v_card.payer_contact_id is distinct from v_send.contact_id)
       or (v_card.expires_on is not null and v_card.expires_on < (now() at time zone v_zone)::date)
       or not exists (select 1 from public.contacts c where c.organization_id = v_job.organization_id
                         and c.id = v_send.contact_id and c.deleted_at is null) then
      v_outcome := 'not_needed';
      exit judge;
    end if;
    -- review (3): a block of the contact's number on WhatsApp now is never bypassed (cannot check = blocked, fail closed)
    select nullif(btrim(coalesce(c.phone_e164, '')), '') into v_phone from public.contacts c
     where c.organization_id = v_job.organization_id and c.id = v_send.contact_id;
    if v_phone is not null then
      v_blocked := app.consent_service_blocked(v_job.organization_id, 'whatsapp', v_phone);
      if v_blocked is distinct from false then
        v_outcome := 'blocked';
        exit judge;
      end if;
    end if;
    -- the first choice's rule without WhatsApp: the preferred channel, then SMS, then email (HEB-07's language rule)
    select nt.template_id, nt.channel into v_template, v_channel
      from app.punch_card_notice_template(v_job.organization_id, v_send.contact_id, v_send.notice_kind) nt;
    if v_template is null or v_channel not in ('sms', 'email') then
      v_outcome := 'no_channel';
      exit judge;
    end if;
    v_problem := app.message_template_sendable(v_job.organization_id, v_template);
    if v_problem is not null then
      perform app.message_send_refused(v_job.organization_id, v_template, v_problem);
      v_outcome := 'template_problem';
      exit judge;
    end if;
    -- the job's own send check judges consent on its channel (a phone block stops SMS to that phone, as today)
    v_new := app.enqueue_job(
      v_job.organization_id, 'message.send',
      jsonb_build_object('channel', v_channel, 'contact_id', v_send.contact_id, 'message_type', 'punch_card_notice',
                         'template_id', v_template, 'punch_card_id', v_card.id, 'event_at', v_job.payload ->> 'event_at'));
    v_outcome := 'fell_back';
  end judge;

  update app.punch_card_whatsapp_fallbacks f
     set refusal = v_refusal, outcome = v_outcome, fallback_job_id = v_new, judged_at = now()
   where f.job_id = p_job;
  return v_outcome;
end;
$$;
revoke all on function app.punch_card_whatsapp_fallback_one(uuid) from public, anon, authenticated, service_role;

create or replace function app.run_punch_card_whatsapp_fallbacks(p_orgs uuid[] default null, p_limit integer default 200)
returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job uuid;
  v_org uuid;
  v_n integer := 0;
  v_state text;
begin
  for v_job, v_org in
    select j.id, j.organization_id
      from app.whatsapp_sends s
      join app.jobs j on j.id = s.job_id
     where s.automatic = 'punch_card'
       and s.created_at > now() - interval '3 days'
       and j.status in ('refused', 'dead')
       and (p_orgs is null or j.organization_id = any (p_orgs))
       and not exists (select 1 from app.punch_card_whatsapp_fallbacks f where f.job_id = j.id)
     order by j.finished_at nulls first, j.id
     limit least(greatest(coalesce(p_limit, 200), 1), 1000)
  loop
    begin
      perform app.punch_card_whatsapp_fallback_one(v_job);
      v_n := v_n + 1;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      -- review (4): a lock conflict rolls back the block (the job's row included) and is tried on a later run
      if v_state in ('40P01', '40001', '55P03') then
        continue;
      end if;
      raise warning 'punch card WhatsApp fallback failed for job %: %', v_job, v_state;
      begin
        insert into app.punch_card_whatsapp_fallbacks (job_id, organization_id, outcome) values (v_job, v_org, 'failed')
        on conflict (job_id) do nothing;
      exception when others then
        null;
      end;
    end;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.run_punch_card_whatsapp_fallbacks(uuid[], integer) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The hourly upkeep: the drafts, then the fallbacks
-- ----------------------------------------------------------------------------
create or replace function app.run_punch_card_whatsapp_upkeep() returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_state text;
begin
  begin
    perform app.run_punch_card_whatsapp_drafts(null);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    raise warning 'crm-punch-card-whatsapp-upkeep: drafts failed (%)', v_state;
  end;
  begin
    perform app.run_punch_card_whatsapp_fallbacks(null, 200);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    raise warning 'crm-punch-card-whatsapp-upkeep: fallbacks failed (%)', v_state;
  end;
end;
$$;
revoke all on function app.run_punch_card_whatsapp_upkeep() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-punch-card-whatsapp-upkeep', '25 0-4,6-23 * * *', 'select app.run_punch_card_whatsapp_upkeep();');
  end if;
end;
$$;
