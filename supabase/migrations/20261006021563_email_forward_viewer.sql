-- =============================================================================
-- EML-04 follow-up, owner's answer (814) ב (21 December 2026; review finding RVW-221): a customer's reply never goes to a viewer
-- =============================================================================
-- "לא מעבירים תשובת לקוח לצופה. התשובה הולכת למי שאחראי לפי סדר 806; אם אין כזה, לבעלים ולמנהלי המערכת. ציר הזמן מציין למי
-- הועבר. חל גם על שולח שהושעה או עזב."
-- * app.email_reply_forward_send (021559's body): the token's person (forward_user_id) is taken only while an active NON-viewer
--   member who reads the record (app.email_forward_reads with p_non_viewer true, as the deal's and record's owners and the
--   owners/admins already were); a viewer, a suspended or departed person falls to 806's order: the email's live deal's
--   owner, else the record's owner, else up to 5 active owners and admins.
-- * public.email_forward_compose (021559's body): the same rule judged again at compose (a person made a viewer after the
--   queueing is refused `person_gone`, as a suspended one was).
-- * public.email_messages.forwarded_to (server only, clients read it through its column grant): the people a STORED reply was
--   forwarded to, written once by email_reply_forward_send; the timeline says "הועבר אל: <names>" (staff names only).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

alter table public.email_messages add column if not exists forwarded_to uuid[] not null default '{}';
grant select (forwarded_to) on public.email_messages to authenticated;

-- ----------------------------------------------------------------------------
-- app.email_reply_forward_send: 021559's body, never to a viewer, and the people written on the stored email
-- ----------------------------------------------------------------------------
create or replace function app.email_reply_forward_send(p_org uuid, p_message uuid, p_job uuid, p_token_sha256 text,
                                                         p_lead uuid, p_contact uuid, p_subject text, p_body text,
                                                         p_verified boolean, p_reply_to text) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_lead uuid;
  v_contact uuid;
  v_token record;
  v_users uuid[] := '{}';
  v_owner uuid;
  v_admin record;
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
    -- the person of the very token the customer answered
    select t.forward_user_id, t.deal_id into v_token from app.email_reply_tokens t
     where t.token_sha256 = p_token_sha256 and t.organization_id = p_org and t.job_id = p_job;
    if v_token.forward_user_id is not null
       -- owner (814) ב: never to a viewer (an active NON-viewer who reads the record), else 806's order below
       and app.email_forward_reads(p_org, v_token.forward_user_id, v_lead, v_contact, true) then
      v_users := array[v_token.forward_user_id];
    else
      -- else the owner of the email's live deal, else the record's owner: an active non-viewer member who reads the record
      if v_token.deal_id is not null then
        select d.owner_id into v_owner from public.deals d
         where d.organization_id = p_org and d.id = v_token.deal_id and d.deleted_at is null;
      end if;
      if v_owner is null then
        if v_contact is not null then
          select c.owner_id into v_owner from public.contacts c where c.organization_id = p_org and c.id = v_contact;
        else
          select l.owner_id into v_owner from public.leads l where l.organization_id = p_org and l.id = v_lead;
        end if;
      end if;
      if v_owner is not null and app.email_forward_reads(p_org, v_owner, v_lead, v_contact, true) then
        v_users := array[v_owner];
      else
        -- (806) א: nobody responsible reads it: the active owners and admins who read it, oldest membership first, at most 5
        for v_admin in
          select m.user_id from public.memberships m
           where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin')
           order by m.created_at, m.user_id
        loop
          continue when not app.email_forward_reads(p_org, v_admin.user_id, v_lead, v_contact, true);
          if cardinality(v_users) < app.email_reply_forward_admins_max() then
            v_users := v_users || v_admin.user_id;
          else
            v_extra := v_extra + 1;
          end if;
        end loop;
      end if;
    end if;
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
  perform app.email_reply_forward_note(p_org, 'failed');
  return 'failed';
end;
$$;
revoke all on function app.email_reply_forward_send(uuid, uuid, uuid, text, uuid, uuid, text, text, boolean, text)
  from public, anon, authenticated, service_role;


-- ----------------------------------------------------------------------------
-- public.email_forward_compose: 021559's body, the person judged again as a non-viewer
-- ----------------------------------------------------------------------------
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

