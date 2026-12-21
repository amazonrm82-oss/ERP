-- =============================================================================
-- RVW-219 ב (EML-04): in sensitive information mode a forwarded email reply writes the view log
-- =============================================================================
-- public.email_forward_compose (021563's body plus the marked lines) answers the stored reply's subject and text to the
-- worker, which emails them to the person (EML-04, owner (806)-(808), (814)). In a business in sensitive information mode
-- (PRV-05) that is a view of the record the reply is kept on, so a successful compose now logs one view of that lead or
-- contact as the person it is forwarded to, in public.record_views with the new kind `email_forward` (ids, the UTC hour
-- and a count only; support false), under the per-person hourly cap of app.record_view_write (past it, the hour's single
-- over_cap row counts it). The person was judged in the composer just before (an active non-viewer who reads the record,
-- app.email_forward_reads), so the helper does not judge readability again. A refused compose logs nothing.
-- A logging failure never stops the forward: the composer catches it and raises one warning; a deadlock (40P01), a
-- serialization failure (40001) or a lock wait (55P03) is raised again, so the claim's transaction rolls back and the job
-- is retried. The access log (public.personal_data_access_log) reads record_views whole, so the row shows with action
-- `email_forward` ("העברת תשובת לקוח במייל").
-- The widened kind check is added NOT VALID here and validated in _email_forward_view_log_validate.sql (RVW-136).
-- Not built: a setting to switch forwards off (needs the owner). Safe to run twice; nothing is dropped but the constraint
-- being replaced, nothing is deleted.

alter table public.record_views drop constraint if exists record_views_kind,
  add constraint record_views_kind check (kind in ('card', 'file', 'over_cap', 'api', 'email_forward')) not valid;

-- One view of a forwarded reply's record as the person p_user (called only by public.email_forward_compose; no grants).
-- Answers whether a row was counted (false outside the mode or for a bad argument).
create or replace function app.email_forward_view_log(p_org uuid, p_user uuid, p_type text, p_id uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_hour timestamptz := date_trunc('hour', now(), 'UTC');
begin
  if p_org is null or p_user is null or p_id is null or p_type is null or p_type not in ('lead', 'contact') then
    return false;
  end if;
  if not app.org_sensitive_mode(p_org) then
    return false;
  end if;

  -- a record already counted this hour: one more view on its row
  update public.record_views v
     set views = v.views + 1, last_at = now()
   where v.organization_id = p_org and v.user_id = p_user and v.hour = v_hour and v.kind = 'email_forward'
     and v.entity_type = p_type and v.entity_id = p_id;
  if found then
    return true;
  end if;

  -- the per-person hourly cap of app.record_view_write: past it, the hour's over_cap row counts the view
  if (select count(*) from public.record_views v
       where v.organization_id = p_org and v.user_id = p_user and v.hour = v_hour and v.kind <> 'over_cap')
     >= app.record_view_hour_cap() then
    insert into public.record_views as v (organization_id, user_id, entity_type, entity_id, kind, hour, support)
    values (p_org, p_user, null, null, 'over_cap', v_hour, false)
    on conflict (organization_id, user_id, hour, kind, entity_type, entity_id)
      do update set views = v.views + 1, last_at = now();
    return true;
  end if;

  insert into public.record_views as v (organization_id, user_id, entity_type, entity_id, kind, hour, support)
  values (p_org, p_user, p_type, p_id, 'email_forward', v_hour, false)
  on conflict (organization_id, user_id, hour, kind, entity_type, entity_id)
    do update set views = v.views + 1, last_at = now();
  return true;
end;
$$;
revoke all on function app.email_forward_view_log(uuid, uuid, text, uuid) from public, anon, authenticated, service_role;

-- RVW-219 ב: 021563's body plus the marked lines (the view log after a successful compose)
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
