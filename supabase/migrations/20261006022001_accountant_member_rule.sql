-- Wave 4 completion round, item 12 (CHN-03; an independent review asked for).
-- * public.accountant_file (the service_role download, owner (828) ב): 021616's body plus the "member of the business" rule
--   of app.accountant_gate (RVW-232, 021648), judged again at download time: a ticket taken by a person who is now an active
--   member of the business answers null. The live grant (accepted, not revoked, business not deleted, plan keys) was already
--   judged again there; it is unchanged. Test 554's pin changed.
-- * public.accountant_home: 021616's body; a business is not listed through a grant whose holder is an active member of it
--   (a pair made before 021648's trigger existed: the gate answers 'none' there), and an invitation is not offered to a person
--   who is an active member of the inviting business (021648 refuses accepting it, hint accountant:is_member).
-- No row is rewritten. Safe to run twice.

create or replace function public.accountant_home() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_email text;
begin
  if v_uid is null then
    return jsonb_build_object('invitations', '[]'::jsonb, 'businesses', '[]'::jsonb);
  end if;
  -- review: only a confirmed sign-in address sees invitations to it
  select lower(u.email) into v_email from auth.users u where u.id = v_uid and u.email_confirmed_at is not null;
  return jsonb_build_object(
    'invitations', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'organization_id', a.organization_id, 'name', o.name,
                                          'invited_at', a.invited_at, 'expires_at', a.invite_expires_at)
                       order by a.invited_at desc)
        from public.accountant_access a
        join public.organizations o on o.id = a.organization_id
       where v_email is not null and a.email = v_email and a.revoked_at is null and a.accepted_at is null
         and a.invite_expires_at > now() and o.deleted_at is null
         -- item 12: accepting is refused while the person is an active member (RVW-232), so it is not offered
         and not exists (select 1 from public.memberships m
                          where m.organization_id = a.organization_id and m.user_id = v_uid and m.status = 'active')), '[]'::jsonb),
    'businesses', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'organization_id', a.organization_id, 'name', o.name,
                                          'accepted_at', a.accepted_at,
                                          'reason', case when not coalesce(app.org_has_feature(o.id, 'accountant_access'), false) then 'plan'
                                                    end)
                       order by o.name, o.id)
        from public.accountant_access a
        join public.organizations o on o.id = a.organization_id
       where a.user_id = v_uid and a.accepted_at is not null and a.revoked_at is null and o.deleted_at is null
         -- item 12: a grant held by an active member (a pair made before 021648) reads nothing (app.accountant_gate), so
         -- the business is not listed through it
         and not exists (select 1 from public.memberships m
                          where m.organization_id = a.organization_id and m.user_id = v_uid and m.status = 'active')), '[]'::jsonb));
end;
$$;
revoke all on function public.accountant_home() from public, anon;
grant execute on function public.accountant_home() to authenticated;

create or replace function public.accountant_file(p_ticket text, p_user uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_ticket app.accountant_file_tickets;
  v_grant  uuid;
  v_file   public.files;
  v_doc    public.accounting_documents;
  v_type   text;
  v_id     uuid;
  v_hour   timestamptz := date_trunc('hour', now(), 'UTC');
begin
  if p_user is null or p_ticket is null or p_ticket !~ '^[0-9a-f]{64}$' then
    return null;
  end if;
  select * into v_ticket from app.accountant_file_tickets t
   where t.user_id = p_user and t.token_sha256 = encode(sha256(convert_to(p_ticket, 'UTF8')), 'hex')
   for update;
  if v_ticket.user_id is null or v_ticket.used_at is not null or v_ticket.expires_at <= now() then
    return null;
  end if;
  update app.accountant_file_tickets t set used_at = now() where t.user_id = p_user;
  -- the grant again: accepted, not revoked, a business not deleted, the plan keys
  select a.id into v_grant from public.accountant_access a
    join public.organizations o on o.id = a.organization_id and o.deleted_at is null
   where a.organization_id = v_ticket.organization_id and a.user_id = p_user and a.accepted_at is not null and a.revoked_at is null;
  -- item 12: an active member reads the business by their role's rules, never also through the accountant's definers
  -- (app.accountant_gate's RVW-232 line, judged again at download time)
  if v_grant is not null and exists (select 1 from public.memberships m
                                      where m.organization_id = v_ticket.organization_id and m.user_id = p_user and m.status = 'active') then
    return null;
  end if;
  if v_grant is null or not coalesce(app.org_has_feature(v_ticket.organization_id, 'accountant_access'), false)
     or not coalesce(app.org_has_feature(v_ticket.organization_id, 'documents'), false) then
    return null;
  end if;
  select * into v_file from public.files f
   where f.organization_id = v_ticket.organization_id and f.id = v_ticket.file_id and f.unconfirmed_since is null
     and f.accounting_document_id is not null;
  if v_file.id is null then
    return null;
  end if;
  select * into v_doc from public.accounting_documents d
   where d.organization_id = v_file.organization_id and d.id = v_file.accounting_document_id;
  if v_doc.id is null then
    return null;
  end if;
  if v_doc.contact_id is not null then
    v_type := 'contact'; v_id := v_doc.contact_id;
  elsif v_doc.deal_id is not null then
    v_type := 'deal'; v_id := v_doc.deal_id;
  elsif v_doc.company_id is not null then
    v_type := 'company'; v_id := v_doc.company_id;
  end if;
  if v_type is null then
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (v_file.organization_id, p_user, 'accountant_view', 'accountant_access', v_grant,
            jsonb_build_object('list', 'file', 'file_id', v_file.id, 'document_id', v_doc.id, 'rows', 1));
  else
    update public.record_views v
       set views = v.views + 1, last_at = now()
     where v.organization_id = v_file.organization_id and v.user_id = p_user and v.hour = v_hour and v.kind = 'file'
       and v.entity_type = v_type and v.entity_id = v_id;
    if not found then
      if (select count(*) from public.record_views v
           where v.organization_id = v_file.organization_id and v.user_id = p_user and v.hour = v_hour and v.kind <> 'over_cap')
         >= app.record_view_hour_cap() then
        insert into public.record_views as v (organization_id, user_id, entity_type, entity_id, kind, hour, support)
        values (v_file.organization_id, p_user, null, null, 'over_cap', v_hour, false)
        on conflict (organization_id, user_id, hour, kind, entity_type, entity_id)
          do update set views = v.views + 1, last_at = now();
      else
        insert into public.record_views as v (organization_id, user_id, entity_type, entity_id, kind, hour, support)
        values (v_file.organization_id, p_user, v_type, v_id, 'file', v_hour, false)
        on conflict (organization_id, user_id, hour, kind, entity_type, entity_id)
          do update set views = v.views + 1, last_at = now();
      end if;
    end if;
  end if;
  update public.accountant_access a set last_used_at = now()
   where a.id = v_grant and (a.last_used_at is null or a.last_used_at < now() - interval '1 minute');
  return jsonb_build_object('path', v_file.storage_path, 'name', v_file.name, 'mime_type', v_file.mime_type, 'sha256', v_file.sha256);
end;
$$;
revoke all on function public.accountant_file(text, uuid) from public, anon, authenticated;
grant execute on function public.accountant_file(text, uuid) to service_role;
