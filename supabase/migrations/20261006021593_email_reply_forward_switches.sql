-- =============================================================================
-- EML-04 follow-up, owner's answer (817) ב with ג (21 December 2026): switching the forward of customers' email replies off
-- =============================================================================
-- "מתג עסקי ב'שעות ותקרות שליחה' (בעלים ומנהלי מערכת, מתועד ב-audit) 'להעביר תשובות של לקוחות גם לאימייל של הנציג' — דלוק
-- כברירת מחדל לעסקים קיימים וחדשים. כשכבוי: התשובה נשמרת ברשומה ובפעמון בלבד, בלי מייל לאף אחד. כשדלוק: גם מתג אישי בהגדרות
-- ההתראות 'לא להעביר אליי תשובות לקוחות באימייל' (כבוי כברירת מחדל); מי שכיבה — התשובה הולכת למי שאחראי אחריו לפי סדר 806
-- (כמו צופה ב-814), והפעמון שלו עדיין מקבל. ההתראה בפעמון לא מושפעת משני המתגים. ציר הזמן מציין 'לא הועבר לאימייל (כבוי
-- בהגדרות העסק)' / 'הועבר אל: <שמות>'."
-- * org_message_settings.email_reply_forward (true by default, so every existing and new business forwards as before):
--   owners/admins of a writable business through the table's column grants and policies; audited by the table's audit
--   trigger like its other columns.
-- * digest_settings.email_reply_forward_off (false by default): the person's own switch, on the person's own settings row
--   in the business (the daily summary's row; the same policies: own row only, while the person holds a role).
-- * app.email_reply_forward_people: 806's order with 814's rule (the token's person, else the email's live deal's owner,
--   else the record's owner, each an active non-viewer who reads the record; else the active owners and admins who read
--   it, oldest membership first, ALL of them: the caller keeps the first 5), optionally passing over a person who switched
--   the personal option on (app.email_reply_forward_wanted), exactly as a viewer is passed over.
-- * app.email_reply_forward_send (021563's body): the bell first, then, while the business switch is on, the forwards to
--   the order with the personal switch honoured. While the business switch is off nothing is forwarded, the stored reply is
--   marked email_messages.forward_off (server only; the timeline says "לא הועבר לאימייל (כבוי בהגדרות העסק)") and the
--   answer is 'off' (a reply that could not be stored, (807), is then kept nowhere and counted as before).
-- * NEW bell notice of the mutable kind `email_reply` (app.email_reply_bell): every reply the send handles tells the people
--   806/814's order chooses IGNORING both switches (at most 5), never with the reply's text or the sender's address: the
--   record type and name only; entity the lead or contact. At most 50 such notices a person a business day. Its own
--   exception block (never stops the forward; 40P01/40001/55P03 raised again). The usual notification rules apply (muted /
--   bell-only kinds, quiet hours, a closed business stores only system notices to its owner).
-- * public.email_forward_compose (021591's body): refuses `forward_off` when the business switched forwards off and
--   `person_off` when the person switched the personal option on after the forward was queued (the row's text is emptied).
-- * Deliberate change: a deal owner who cannot take the reply (a viewer, someone who cannot read the record, or one who
--   opted out) now passes it to the record's owner before the owners and admins, (806)'s order as written (021563 went
--   straight to the owners and admins).
-- * A forward step that fails (any error but 40P01/40001/55P03) rolls back its block; the bell is then sent (again) after the
--   block, so the people are told whenever they were chosen (a failure while choosing them tells no one) and the answer is
--   'failed'.
-- * Owner's words for the (807) case (a business that cannot write): with the business switch off, or everyone opted out,
--   the reply is kept nowhere and only the bell tells.
-- The kinds constraints are 021496's lists plus 'email_reply', re-added NOT VALID here and validated in the next file.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

alter table public.org_message_settings add column if not exists email_reply_forward boolean not null default true;
grant select (email_reply_forward), insert (email_reply_forward), update (email_reply_forward) on public.org_message_settings to authenticated;

alter table public.digest_settings add column if not exists email_reply_forward_off boolean not null default false;
grant insert (email_reply_forward_off), update (email_reply_forward_off) on public.digest_settings to authenticated;

alter table public.email_messages add column if not exists forward_off boolean not null default false;
grant select (forward_off) on public.email_messages to authenticated;

alter table public.notifications
  drop constraint if exists notifications_kinds,
  add constraint notifications_kinds check (type in (
    'system', 'assigned', 'task_reminder', 'inquiry', 'automation',
    'lead_new', 'mention', 'follow', 'meeting_scheduled', 'meeting_reminder', 'meeting_cancelled',
    'automation_failed', 'quote', 'quote_viewed', 'payment', 'response_overdue', 'punch_card', 'signature_reminder',
    'library_viewed', 'approval', 'record_shared', 'conversation_assigned', 'email_reply')) not valid;

alter table public.notification_settings
  drop constraint if exists notification_settings_kinds,
  add constraint notification_settings_kinds check (
    muted <@ array['assigned', 'task_reminder', 'inquiry', 'automation',
                   'lead_new', 'mention', 'follow', 'meeting_scheduled', 'meeting_reminder', 'meeting_cancelled',
                   'automation_failed', 'quote', 'quote_viewed', 'payment', 'response_overdue', 'punch_card', 'signature_reminder',
                   'library_viewed', 'approval', 'record_shared', 'conversation_assigned', 'email_reply']
    and no_push <@ array['assigned', 'task_reminder', 'inquiry', 'automation',
                         'lead_new', 'mention', 'follow', 'meeting_scheduled', 'meeting_reminder', 'meeting_cancelled',
                         'automation_failed', 'quote', 'quote_viewed', 'payment', 'response_overdue', 'punch_card', 'signature_reminder',
                         'library_viewed', 'approval', 'record_shared', 'conversation_assigned', 'email_reply']) not valid;

-- ----------------------------------------------------------------------------
-- The two switches (definer, no grants)
-- ----------------------------------------------------------------------------
-- The business forwards customers' replies by email (no row = the default, on).
create or replace function app.email_reply_forward_on(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select s.email_reply_forward from public.org_message_settings s where s.organization_id = p_org), true);
$$;
revoke all on function app.email_reply_forward_on(uuid) from public, anon, authenticated, service_role;

-- The person still wants customers' replies by email in this business (no row = yes).
create or replace function app.email_reply_forward_wanted(p_org uuid, p_user uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select not coalesce((select d.email_reply_forward_off from public.digest_settings d
                        where d.organization_id = p_org and d.user_id = p_user), false);
$$;
revoke all on function app.email_reply_forward_wanted(uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 806's order with 814's rule (021563's lines), optionally passing over a person who asked not to get replies by email
-- ----------------------------------------------------------------------------
-- Answers the token's person, else the deal's owner, else the record's owner (one person), else every active owner and admin
-- who reads the record, oldest membership first (the caller keeps the first app.email_reply_forward_admins_max()); '{}' when
-- nobody. p_honour_switch true = a person with digest_settings.email_reply_forward_off is passed over like a viewer.
create or replace function app.email_reply_forward_people(p_org uuid, p_job uuid, p_token_sha256 text, p_lead uuid,
                                                          p_contact uuid, p_honour_switch boolean) returns uuid[]
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_token record;
  v_owner uuid;
  v_admin record;
  v_users uuid[] := '{}';
begin
  select t.forward_user_id, t.deal_id into v_token from app.email_reply_tokens t
   where t.token_sha256 = p_token_sha256 and t.organization_id = p_org and t.job_id = p_job;
  if v_token.forward_user_id is not null
     and app.email_forward_reads(p_org, v_token.forward_user_id, p_lead, p_contact, true)
     and (not p_honour_switch or app.email_reply_forward_wanted(p_org, v_token.forward_user_id)) then
    return array[v_token.forward_user_id];
  end if;
  if v_token.deal_id is not null then
    select d.owner_id into v_owner from public.deals d
     where d.organization_id = p_org and d.id = v_token.deal_id and d.deleted_at is null;
    -- owner (817) ב: an owner who opted out is passed over like a viewer (the next in the order: the record's owner)
    if v_owner is not null and not (app.email_forward_reads(p_org, v_owner, p_lead, p_contact, true)
                                    and (not p_honour_switch or app.email_reply_forward_wanted(p_org, v_owner))) then
      v_owner := null;
    end if;
  end if;
  if v_owner is null then
    if p_contact is not null then
      select c.owner_id into v_owner from public.contacts c where c.organization_id = p_org and c.id = p_contact;
    else
      select l.owner_id into v_owner from public.leads l where l.organization_id = p_org and l.id = p_lead;
    end if;
  end if;
  if v_owner is not null and app.email_forward_reads(p_org, v_owner, p_lead, p_contact, true)
     and (not p_honour_switch or app.email_reply_forward_wanted(p_org, v_owner)) then
    return array[v_owner];
  end if;
  for v_admin in
    select m.user_id from public.memberships m
     where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin')
     order by m.created_at, m.user_id
  loop
    continue when not app.email_forward_reads(p_org, v_admin.user_id, p_lead, p_contact, true);
    continue when p_honour_switch and not app.email_reply_forward_wanted(p_org, v_admin.user_id);
    v_users := v_users || v_admin.user_id;
  end loop;
  return v_users;
end;
$$;
revoke all on function app.email_reply_forward_people(uuid, uuid, text, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The bell (owner (817) ב): one notice of kind email_reply per person, the record type and name only
-- ----------------------------------------------------------------------------
-- At most app.email_reply_bell_max() (50) such notices a person a business day; never raises but 40P01/40001/55P03.
create or replace function app.email_reply_bell_max() returns integer
language sql immutable
set search_path = ''
as $$ select 50 $$;
revoke all on function app.email_reply_bell_max() from public, anon, authenticated, service_role;

create or replace function app.email_reply_bell(p_org uuid, p_lead uuid, p_contact uuid, p_users uuid[]) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_title text;
  v_type text;
  v_id uuid;
  v_since timestamptz;
  v_zone text;
  v_user uuid;
  v_sent integer := 0;
  v_state text;
begin
  if p_org is null or coalesce(cardinality(p_users), 0) = 0 then
    return 0;
  end if;
  begin
    if p_contact is not null then
      v_type := 'contact';
      v_id := p_contact;
      select 'התקבלה תשובה באימייל, איש קשר: ' || left(coalesce(nullif(btrim(c.full_name), ''), 'איש קשר'), 200)
        into v_title
        from public.contacts c where c.organization_id = p_org and c.id = p_contact;
    elsif p_lead is not null then
      v_type := 'lead';
      v_id := p_lead;
      select 'התקבלה תשובה באימייל, ליד: '
             || left(coalesce(nullif(btrim(l.full_name), ''), nullif(btrim(l.company_name), ''), 'ליד'), 200)
        into v_title
        from public.leads l where l.organization_id = p_org and l.id = p_lead;
    end if;
    if v_title is null then
      return 0;
    end if;
    v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = p_org));
    v_since := (date_trunc('day', now() at time zone v_zone) at time zone v_zone);
    foreach v_user in array p_users loop
      continue when (select count(*) from public.notifications n
                      where n.user_id = v_user and n.organization_id = p_org and n.type = 'email_reply'
                        and n.created_at >= v_since) >= app.email_reply_bell_max();
      insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id)
      values (p_org, v_user, 'email_reply', v_title, v_type, v_id);
      v_sent := v_sent + 1;
    end loop;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'email reply bell not sent (%): %', p_org, v_state;
  end;
  return v_sent;
end;
$$;
revoke all on function app.email_reply_bell(uuid, uuid, uuid, uuid[]) from public, anon, authenticated, service_role;

-- owner (817) ב: 021563's body; the people chosen by app.email_reply_forward_people (the same order), the business switch,
-- the personal switch and the bell
create or replace function app.email_reply_forward_send(p_org uuid, p_message uuid, p_job uuid, p_token_sha256 text,
                                                         p_lead uuid, p_contact uuid, p_subject text, p_body text,
                                                         p_verified boolean, p_reply_to text) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_lead uuid;
  v_contact uuid;
  v_users uuid[] := '{}';
  -- owner (817) ב: the people told in the bell (both switches ignored)
  v_bell uuid[] := '{}';
  v_extra integer := 0;
  v_user uuid;
  v_job uuid;
  v_forward uuid;
  v_since timestamptz;
  v_limits record;
  v_queued integer := 0;
  -- owner (814) ב: the people a stored reply was forwarded to, written on the email for its timeline
  v_to uuid[] := '{}';
  v_capped integer := 0;
  v_reply uuid := coalesce(p_message, gen_random_uuid());
  v_replies integer;
  v_state text;
begin
  begin
    if p_message is not null then
      if exists (select 1 from app.email_reply_forwards f where f.message_id = p_message) then
        return 'exists';
      end if;
      select em.lead_id, em.contact_id into v_lead, v_contact from public.email_messages em
       where em.organization_id = p_org and em.message_id = p_message and em.direction = 'inbound';
    else
      v_lead := case when p_contact is null then p_lead end;
      v_contact := p_contact;
    end if;
    if v_lead is null and v_contact is null then
      perform app.email_reply_forward_note(p_org, 'no_target');
      return 'no_target';
    end if;
    -- owner (817) ב: the bell goes to the people 806's order (with 814's non-viewer rule) chooses IGNORING both switches;
    -- the email forward to the same order where a person who asked not to get replies by email is passed over
    v_bell := app.email_reply_forward_people(p_org, p_job, p_token_sha256, v_lead, v_contact, false);
    v_bell := coalesce(v_bell[1:app.email_reply_forward_admins_max()], '{}');
    if not app.email_reply_forward_on(p_org) then
      -- owner (817) ב: the business switched forwards off: the reply is kept on the record and told in the bell only
      perform app.email_reply_bell(p_org, v_lead, v_contact, v_bell);
      if p_message is not null then
        update public.email_messages em set forward_off = true
         where em.organization_id = p_org and em.message_id = p_message;
      end if;
      return 'off';
    end if;
    v_users := app.email_reply_forward_people(p_org, p_job, p_token_sha256, v_lead, v_contact, true);
    if cardinality(v_users) > app.email_reply_forward_admins_max() then
      v_extra := cardinality(v_users) - app.email_reply_forward_admins_max();
      v_users := v_users[1:app.email_reply_forward_admins_max()];
    end if;
    perform app.email_reply_bell(p_org, v_lead, v_contact, v_bell);
    if cardinality(v_users) = 0 then
      perform app.email_reply_forward_note(p_org, 'no_target');
      return 'no_target';
    end if;
    if not exists (select 1 from app.job_kind_seen s
                    where s.kind = 'email.forward' and s.last_claimed_at > now() - interval '1 day') then
      perform app.email_reply_forward_note(p_org, 'unavailable');
      return 'unavailable';
    end if;
    for v_i in 1 .. v_extra loop
      perform app.email_reply_forward_note(p_org, 'capped');
    end loop;
    v_capped := v_extra;
    v_since := (date_trunc('day', now() at time zone app.intake_zone((select o.timezone from public.organizations o where o.id = p_org)))
                at time zone app.intake_zone((select o.timezone from public.organizations o where o.id = p_org)));
    select * into v_limits from app.email_reply_forward_limits();
    -- delta review: at most per_email (10) distinct REPLIES to one sent email are forwarded a business day, under one lock
    -- per business and sent email; the people one reply reaches count once, so the (806) fallback never spends it
    perform pg_advisory_xact_lock(hashtextextended('email_reply_forward_source:' || p_org::text || ':'
                                                   || coalesce(p_job::text, ''), 0));
    select count(distinct coalesce(f.reply_id, f.message_id)) into v_replies
      from app.email_reply_forwards f
     where f.organization_id = p_org and f.source_job_id = p_job and f.created_at >= v_since;
    if v_replies >= v_limits.per_email then
      foreach v_user in array v_users loop
        perform app.email_reply_forward_note(p_org, 'capped');
      end loop;
      return 'capped';
    end if;
    foreach v_user in array v_users loop
      -- the person's cap, judged under one lock per business and person (the business day in the business's zone)
      perform pg_advisory_xact_lock(hashtextextended('email_reply_forward:' || p_org::text || ':' || v_user::text, 0));
      if (select count(*) from app.email_reply_forwards f
              where f.organization_id = p_org and f.user_id = v_user and f.created_at >= v_since) >= v_limits.per_person then
        perform app.email_reply_forward_note(p_org, 'capped');
        v_capped := v_capped + 1;
        continue;
      end if;
      v_forward := gen_random_uuid();
      v_job := app.enqueue_job(p_org, 'email.forward', jsonb_build_object('forward_id', v_forward, 'user_id', v_user), null);
      insert into app.email_reply_forwards (id, message_id, reply_id, organization_id, user_id, job_id, source_job_id, lead_id,
                                            contact_id, subject, body, sender_verified, reply_address)
      values (v_forward, p_message, v_reply, p_org, v_user, v_job, p_job,
              case when p_message is null then v_lead end, case when p_message is null then v_contact end,
              case when p_message is null then left(p_subject, 255) end,
              case when p_message is null then left(p_body, 20000) end,
              coalesce(p_verified, false), left(lower(btrim(p_reply_to)), 254));
      v_queued := v_queued + 1;
      v_to := v_to || v_user;
    end loop;
    if p_message is not null and cardinality(v_to) > 0 then
      update public.email_messages em set forwarded_to = v_to
       where em.organization_id = p_org and em.message_id = p_message;
    end if;
    return case when v_queued > 0 then 'queued' else 'capped' end;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'email reply not forwarded (%): %', p_org, v_state;
  end;
  -- owner (817) ב: the bell always tells. The failure rolled the block back, the bell with it, so the people chosen before
  -- it (v_bell survives the rollback) are told again here; the bell has its own exception block
  perform app.email_reply_bell(p_org, v_lead, v_contact, v_bell);
  perform app.email_reply_forward_note(p_org, 'failed');
  return 'failed';
end;
$$;
revoke all on function app.email_reply_forward_send(uuid, uuid, uuid, text, uuid, uuid, text, text, boolean, text)
  from public, anon, authenticated, service_role;



-- owner (817) ב: 021591's body plus the two marked refusals (forward_off, person_off)
create or replace function public.email_forward_compose(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_org public.organizations;
  v_user uuid;
  v_fwd app.email_reply_forwards;
  v_em public.email_messages;
  v_lead uuid;
  v_contact uuid;
  v_subject text;
  v_text text;
  v_verified boolean;
  v_name text;
  v_record_name text;
  v_to text;
  v_reply text;
  v_bcc text;
  v_code text;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'email.forward' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('email.forward', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  v_user := (v_job.payload ->> 'user_id')::uuid;
  -- the forward this job was queued for: by its id, or (a job queued under 021548) by the stored message
  if v_job.payload ? 'forward_id' then
    select * into v_fwd from app.email_reply_forwards f
     where f.id = (v_job.payload ->> 'forward_id')::uuid and f.organization_id = v_job.organization_id
       and f.job_id = v_job.id and f.user_id = v_user
     for update;
  else
    select * into v_fwd from app.email_reply_forwards f
     where f.message_id = (v_job.payload ->> 'message_id')::uuid and f.organization_id = v_job.organization_id
       and f.job_id = v_job.id and f.user_id = v_user
     for update;
  end if;
  if v_fwd.id is null then
    return jsonb_build_object('refused', 'gone');
  end if;

  select * into v_org from public.organizations o where o.id = v_job.organization_id;
  -- (807) ב: a business that cannot write still gets its forwards while it exists and is not cancelled
  if v_org.id is null or not app.email_reply_forward_open(v_org.id) then
    v_code := 'business_closed';
  -- owner (817) ב: the business switched forwards off after this one was queued: nothing goes by email
  elsif not app.email_reply_forward_on(v_org.id) then
    v_code := 'forward_off';
  elsif v_fwd.message_id is not null then
    -- the stored inbound reply (it moves with conversions and merges)
    select * into v_em from public.email_messages em
     where em.organization_id = v_org.id and em.message_id = v_fwd.message_id and em.direction = 'inbound';
    if v_em.id is null then
      v_code := 'gone';
    else
      v_lead := v_em.lead_id;
      v_contact := v_em.contact_id;
      v_subject := v_em.subject;
      v_text := v_em.body;
      v_verified := v_em.sender_verified;
    end if;
  elsif v_fwd.emptied_at is not null then
    v_code := 'gone';
  else
    v_lead := v_fwd.lead_id;
    v_contact := v_fwd.contact_id;
    v_subject := v_fwd.subject;
    v_text := v_fwd.body;
    v_verified := coalesce(v_fwd.sender_verified, false);
  end if;
  if v_code is null then
    if v_contact is not null then
      select c.full_name into v_record_name from public.contacts c
       where c.organization_id = v_org.id and c.id = v_contact and c.deleted_at is null;
    else
      select l.full_name into v_record_name from public.leads l
       where l.organization_id = v_org.id and l.id = v_lead and l.deleted_at is null;
    end if;
    if not found or num_nonnulls(v_lead, v_contact) <> 1 then
      v_code := 'record_gone';
    -- owner (814) ב: the person is judged again as an active NON-viewer who reads the record
    elsif not app.email_forward_reads(v_org.id, v_user, v_lead, v_contact, true) then
      v_code := 'person_gone';
    -- owner (817) ב: the person asked not to get customers' replies by email after this one was queued
    elsif not app.email_reply_forward_wanted(v_org.id, v_user) then
      v_code := 'person_off';
    end if;
  end if;
  if v_code is null then
    select nullif(btrim(coalesce(u.email, '')), '') into v_to from auth.users u where u.id = v_user;
    if not coalesce(app.email_address_ok(v_to), false) then
      v_code := 'no_address';
    end if;
  end if;
  if v_code is not null then
    perform app.email_reply_forward_empty(v_fwd.id);
    return jsonb_build_object('refused', v_code);
  end if;
  update app.email_reply_forwards f set composed_at = now() where f.id = v_fwd.id;
  -- RVW-219 ב: in sensitive information mode the reply's text is about to reach the person, so one view of the record it
  -- is kept on is logged as that person (kind email_forward). A logging failure never stops the forward (one warning);
  -- a deadlock, a serialization failure or a lock wait is raised again, so the job is retried as for any other conflict
  if app.org_sensitive_mode(v_org.id) then
    begin
      perform app.email_forward_view_log(v_org.id, v_user,
                                         case when v_contact is not null then 'contact' else 'lead' end,
                                         coalesce(v_contact, v_lead));
    exception
      when deadlock_detected or serialization_failure or lock_not_available then
        raise;
      when others then
        raise warning 'email forward: the view log could not be written (sqlstate %)', sqlstate;
    end;
  end if;
  -- the invitation's rule (USR-09): a business name holding a link, an address or a scheme goes as the neutral word
  v_name := case
              when v_org.name is null or btrim(v_org.name) = '' or position('@' in v_org.name) > 0 or position('://' in v_org.name) > 0
                   or coalesce(app.message_external_link(v_org.name, null, null), true) then 'העסק'
              else v_org.name
            end;
  -- (808) ג: the customer's address as the Reply-To, only a plain one
  v_reply := case when coalesce(app.email_address_ok(v_fwd.reply_address), false) then v_fwd.reply_address end;
  -- the person's own bcc- address (public.email_bcc_address's rule: an active non-viewer member, the plan key); never made here
  if exists (select 1 from public.memberships m
              where m.organization_id = v_org.id and m.user_id = v_user and m.status = 'active' and m.role <> 'viewer')
     and coalesce(app.org_has_feature(v_org.id, 'email_inbound'), false) then
    select a.local_part into v_bcc from app.email_inbound_addresses a
     where a.organization_id = v_org.id and a.kind = 'bcc' and a.user_id = v_user and a.active;
  end if;
  return jsonb_build_object(
    'to', v_to,
    'business_name', v_name,
    'record_kind', case when v_contact is not null then 'contact' else 'lead' end,
    'record_id', coalesce(v_contact, v_lead),
    'record_name', left(btrim(regexp_replace(coalesce(v_record_name, ''), '[[:cntrl:]]+', ' ', 'g')), 120),
    'subject', v_subject,
    'text', coalesce(v_text, ''),
    'sender_verified', coalesce(v_verified, false),
    'stored', v_fwd.message_id is not null,
    'reply_to', v_reply,
    'bcc_local_part', v_bcc);
end;
$$;
revoke all on function public.email_forward_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.email_forward_compose(uuid, uuid) to service_role;
