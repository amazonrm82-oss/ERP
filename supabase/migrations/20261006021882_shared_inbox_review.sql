-- =============================================================================
-- EML-07 review fixes (independent review of lane/w5-s2): 021881's shared inbox
-- =============================================================================
-- 1. A business with `shared_inbox` but not `email_inbound`: public.email_attachment_record (021557's body, one condition)
--    keeps an attachment under either key, and public.email_inbound (021881's body, two conditions) takes a reply (reply+)
--    under either key, so the answers to an email sent from a shared inbox's conversation come back to it.
-- 2. The round robin (app.shared_inbox_assign, 021881's body) never picks someone on leave now (app.member_on_leave; lead's
--    choice: working hours are not judged), and (6) reads the inbox's assignment without a lock first, locking the row only
--    for a round robin.
-- 4. When an inbox's team is deleted (the FK's own set-null, pg_trigger_depth() > 1) its round robin is switched off
--    (assign_mode 'none') and server-only app.shared_inboxes.team_removed_at is stamped; public.shared_inboxes_list answers
--    `team_removed` (the settings card says "הצוות נמחק, החלוקה כובתה"); a person's save clears it.
-- 5. Only switched-on inboxes count toward the cap of 3 (public.shared_inbox_save); switching an inbox on, or renewing a
--    switched-off one, needs room (public.shared_inbox_set, hint shared_inbox:max); the list answers `active_count`. A second
--    cap counts every row of a business, switched-off ones too: 20 (app.shared_inbox_total_max(), hint shared_inbox:total_max).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

alter table app.shared_inboxes add column if not exists team_removed_at timestamptz;

-- delta review: at most 20 inbox rows a business, switched-off ones included (public.shared_inbox_save, hint shared_inbox:total_max)
create or replace function app.shared_inbox_total_max() returns integer
language sql immutable
set search_path = ''
as $$ select 20 $$;
revoke all on function app.shared_inbox_total_max() from public, anon, authenticated, service_role;

-- review 4: the team's deletion switches the round robin off (only the FK's own set-null; a person's save sets team_id itself)
create or replace function app.shared_inboxes_team_removed() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.team_id is not null and new.team_id is null and pg_trigger_depth() > 1 then
    new.assign_mode := 'none';
    new.team_removed_at := now();
  end if;
  return new;
end;
$$;
revoke all on function app.shared_inboxes_team_removed() from public, anon, authenticated, service_role;

create or replace trigger shared_inboxes_team_removed before update of team_id on app.shared_inboxes
  for each row execute function app.shared_inboxes_team_removed();

create or replace function public.shared_inboxes_list(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'in_plan', app.org_has_feature(p_org, 'shared_inbox'),
    'max', app.shared_inbox_max(),
    -- review 5: only switched-on inboxes count toward the cap
    'active_count', (select count(*) from app.shared_inboxes s where s.organization_id = p_org and s.active),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'label', s.label, 'active', s.active,
                                          'local_part', case when s.active then s.local_part end,
                                          'assign_mode', s.assign_mode, 'team_id', s.team_id,
                                          -- review 4: the inbox's team was deleted and its round robin switched off
                                          'team_removed', s.team_removed_at is not null)
                       order by s.created_at, s.id)
        from app.shared_inboxes s where s.organization_id = p_org), '[]'::jsonb));
end;
$$;
revoke all on function public.shared_inboxes_list(uuid) from public, anon;
grant execute on function public.shared_inboxes_list(uuid) to authenticated;

create or replace function public.shared_inbox_save(p_org uuid, p_id uuid, p_label text, p_assign_mode text, p_team uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_label text := btrim(coalesce(p_label, ''));
  v_id uuid;
  v_count integer;
begin
  if not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if not app.org_has_feature(p_org, 'shared_inbox') then
    raise exception 'the shared inbox is not included in this plan' using errcode = 'P0001', hint = 'feature:shared_inbox';
  end if;
  if char_length(v_label) not between 1 and 40 or v_label ~ '[[:cntrl:]]' then
    raise exception 'the inbox name is not valid' using errcode = 'P0001', hint = 'shared_inbox:label';
  end if;
  if p_assign_mode is null or p_assign_mode not in ('none', 'round_robin') then
    raise exception 'unknown assignment' using errcode = '22023';
  end if;
  if p_team is not null and not exists (select 1 from public.teams t where t.organization_id = p_org and t.id = p_team) then
    raise exception 'the team is not of this business' using errcode = 'P0001', hint = 'shared_inbox:team';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shared_inbox:' || p_org::text, 0));
  if p_id is null then
    -- review 5: only switched-on inboxes count (a switched-off one is brought back with "renew")
    select count(*) into v_count from app.shared_inboxes s where s.organization_id = p_org and s.active;
    if v_count >= app.shared_inbox_max() then
      raise exception 'the business has the most shared inboxes' using errcode = 'P0001', hint = 'shared_inbox:max';
    end if;
    -- delta review: every row counts toward a second cap (switched-off ones included; nothing is ever deleted)
    if (select count(*) from app.shared_inboxes s where s.organization_id = p_org) >= app.shared_inbox_total_max() then
      raise exception 'the business has the most shared inbox rows' using errcode = 'P0001', hint = 'shared_inbox:total_max';
    end if;
    insert into app.shared_inboxes (organization_id, local_part, label, assign_mode, team_id)
    values (p_org, 'inbox-' || encode(extensions.gen_random_bytes(16), 'hex'), v_label, p_assign_mode, p_team)
    returning id into v_id;
  else
    update app.shared_inboxes s
       set label = v_label, assign_mode = p_assign_mode, team_id = p_team, team_removed_at = null, updated_at = now()
     where s.organization_id = p_org and s.id = p_id
    returning s.id into v_id;
    if v_id is null then
      raise exception 'no such inbox' using errcode = 'P0001', hint = 'shared_inbox:not_found';
    end if;
  end if;
  -- never the address in the audit log
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'shared_inbox', 'organizations', p_org,
          jsonb_build_object('action', case when p_id is null then 'created' else 'updated' end, 'inbox_id', v_id,
                             'label', v_label, 'assign_mode', p_assign_mode, 'team_id', p_team));
  return public.shared_inboxes_list(p_org);
end;
$$;
revoke all on function public.shared_inbox_save(uuid, uuid, text, text, uuid) from public, anon;
grant execute on function public.shared_inbox_save(uuid, uuid, text, text, uuid) to authenticated;

create or replace function public.shared_inbox_set(p_org uuid, p_id uuid, p_action text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('on', 'off', 'renew') then
    raise exception 'unknown action' using errcode = '22023';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if p_action <> 'off' and not app.org_has_feature(p_org, 'shared_inbox') then
    raise exception 'the shared inbox is not included in this plan' using errcode = 'P0001', hint = 'feature:shared_inbox';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shared_inbox:' || p_org::text, 0));
  -- review 5: switching an inbox on (or renewing a switched-off one) needs room among the switched-on inboxes
  if p_action <> 'off'
     and exists (select 1 from app.shared_inboxes s where s.organization_id = p_org and s.id = p_id and not s.active)
     and (select count(*) from app.shared_inboxes s where s.organization_id = p_org and s.active) >= app.shared_inbox_max() then
    raise exception 'the business has the most shared inboxes' using errcode = 'P0001', hint = 'shared_inbox:max';
  end if;
  update app.shared_inboxes s
     set active = (p_action <> 'off'),
         local_part = case when p_action = 'renew' then 'inbox-' || encode(extensions.gen_random_bytes(16), 'hex')
                           else s.local_part end,
         updated_at = now()
   where s.organization_id = p_org and s.id = p_id
  returning s.id into v_id;
  if v_id is null then
    raise exception 'no such inbox' using errcode = 'P0001', hint = 'shared_inbox:not_found';
  end if;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'shared_inbox', 'organizations', p_org, jsonb_build_object('action', p_action, 'inbox_id', v_id));
  return public.shared_inboxes_list(p_org);
end;
$$;
revoke all on function public.shared_inbox_set(uuid, uuid, text) from public, anon;
grant execute on function public.shared_inbox_set(uuid, uuid, text) to authenticated;

create or replace function app.shared_inbox_assign(p_org uuid, p_local text, p_lead uuid, p_contact uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_inbox record;
  v_state uuid;
  v_user uuid;
  v_title text;
  v_code text;
  v_mode text;
begin
  begin
    -- review 6: a cheap read first; the row is locked only for a round robin
    select s.assign_mode into v_mode from app.shared_inboxes s
     where s.organization_id = p_org and s.local_part = p_local and s.active;
    if v_mode is distinct from 'round_robin' then
      return;
    end if;
    -- the inbox row is the round robin's lock (two emails of one inbox take turns one after the other)
    select s.id, s.assign_mode, s.team_id, s.last_assigned_to into v_inbox
      from app.shared_inboxes s
     where s.organization_id = p_org and s.local_part = p_local and s.active
       for update;
    if not found or v_inbox.assign_mode <> 'round_robin' then
      return;
    end if;
    select cs.id into v_state from public.conversation_states cs
     where cs.organization_id = p_org and cs.assigned_to is null
       and ((p_lead is not null and cs.lead_id = p_lead) or (p_lead is null and cs.contact_id = p_contact));
    if v_state is null then
      -- no conversation, or it already has an assignee (kept)
      return;
    end if;
    select m.user_id into v_user
      from public.memberships m
     where m.organization_id = p_org and m.status = 'active' and m.role <> 'viewer'
       and (v_inbox.team_id is null or exists (
             select 1 from public.team_members tm
              where tm.organization_id = p_org and tm.team_id = v_inbox.team_id and tm.user_id = m.user_id))
       and app.conversation_assignee_ok(p_org, p_lead, p_contact, m.user_id)
       -- review 2 (lead's choice): never someone on leave now (HEB-08); working hours are not judged
       and not coalesce(app.member_on_leave(p_org, m.user_id, now()), false)
     -- the next one after the inbox's last assignee, by user id, then from the start
     order by (v_inbox.last_assigned_to is not null and m.user_id <= v_inbox.last_assigned_to), m.user_id
     limit 1;
    if v_user is null then
      return;
    end if;
    update public.conversation_states cs set assigned_to = v_user
     where cs.organization_id = p_org and cs.id = v_state and cs.assigned_to is null;
    if not found then
      return;
    end if;
    update app.shared_inboxes s set last_assigned_to = v_user, updated_at = now()
     where s.organization_id = p_org and s.id = v_inbox.id;
    -- MSG-07's notice (its trigger answers a person's change only; this is the server's), the same title
    if p_lead is not null then
      select 'הוקצתה לך שיחה עם ליד: '
             || left(coalesce(nullif(btrim(l.full_name), ''), nullif(btrim(l.company_name), ''), 'ליד'), 200)
        into v_title
        from public.leads l where l.organization_id = p_org and l.id = p_lead;
    else
      select 'הוקצתה לך שיחה עם איש קשר: ' || left(coalesce(nullif(btrim(c.full_name), ''), 'איש קשר'), 200)
        into v_title
        from public.contacts c where c.organization_id = p_org and c.id = p_contact;
    end if;
    if v_title is not null then
      insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id)
      values (p_org, v_user, 'conversation_assigned', v_title,
              case when p_lead is not null then 'conversation_lead' else 'conversation_contact' end, coalesce(p_lead, p_contact));
    end if;
  exception when others then
    -- never fails the email: the conversation stays unassigned and a person assigns it
    get stacked diagnostics v_code = returned_sqlstate;
    raise warning 'shared inbox conversation not assigned (%): %', p_org, v_code;
  end;
end;
$$;
revoke all on function app.shared_inbox_assign(uuid, text, uuid, uuid) from public, anon, authenticated, service_role;

-- review 1: 021557's body, either inbound key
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
  -- review 1 (021882): either inbound key (a shared inbox's email holds only shared_inbox)
  elsif not (coalesce(app.org_has_feature(v_row.organization_id, 'email_inbound'), false)
             or coalesce(app.org_has_feature(v_row.organization_id, 'shared_inbox'), false))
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


-- review 1: 021881's body, a reply under either inbound key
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
  -- owner (811) א: the record of the first BCC entry, named on every other entry of the same email
  v_first_lead uuid;
  v_first_contact uuid;
  v_uploads jsonb := '[]'::jsonb;
  -- owner (807) ב: a reply to a business that cannot write (read-only, suspended, waiting for deletion) is forwarded only
  v_unstored boolean := false;
  v_forwarded text;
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

  -- owner (807) ב: a reply (reply+) to a business that still exists, is not cancelled and cannot write is NOT stored on the
  -- record (no messages row) but IS forwarded to the person; BCC and leads- mail there stay refused (not stored)
  -- review 1 (021882): a reply (reply+) is taken under either inbound key, so a shared inbox's answers come back
  v_unstored := v_route.kind = 'reply'
                and (app.org_has_feature(v_route.organization_id, 'email_inbound')
                     or app.org_has_feature(v_route.organization_id, 'shared_inbox'))
                and not app.org_writable(v_route.organization_id) and app.email_reply_forward_open(v_route.organization_id);
  -- the plan key and the business's state
  -- EML-07: a shared inbox (inbox-) has its own plan key and takes mail like intake (app.org_takes_leads)
  if not v_unstored and (not (app.org_has_feature(v_route.organization_id,
                                                 case when v_route.kind = 'shared' then 'shared_inbox' else 'email_inbound' end)
                              or (v_route.kind = 'reply' and app.org_has_feature(v_route.organization_id, 'shared_inbox')))
     or (v_route.kind in ('intake', 'shared') and not app.org_takes_leads(v_route.organization_id))
     or (v_route.kind not in ('intake', 'shared') and not app.org_writable(v_route.organization_id))) then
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

    if v_route.kind in ('intake', 'shared') then
      -- CAP-14 and EML-07 (the same rules): the sender is the Reply-To address when present (a forwarded inquiry), else From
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
      if v_unstored then
        -- (807) ב: nothing is kept on the record; the text waits server-only on the forward rows until their jobs end
        v_forwarded := app.email_reply_forward_send(v_route.organization_id, null, v_route.job_id,
                                                    encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex'),
                                                    case when v_contact is null then v_lead end, v_contact, v_subject, v_text,
                                                    v_aligned, coalesce(v_reply, v_from));
        if v_forwarded = 'queued' then
          return jsonb_build_object('status', 'forwarded');
        end if;
        -- independent review: nobody got it, so nothing at all was kept (counted; the forward's own reason counted too)
        perform app.email_inbound_drop_note(v_route.organization_id, 'forward_none');
        return jsonb_build_object('status', 'not_kept');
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
                jsonb_build_object('kind', 'email_bcc', 'attachments', v_attachments)
                  -- owner (811) א: the files are kept once, on the first entry; every other entry of an email with attachments
                  -- names that entry and its record (server-written; the timeline links to it only for a reader of that record)
                  || case when v_first_activity is not null and coalesce(v_attachments, 0) > 0
                          then jsonb_build_object('attachments_on', jsonb_strip_nulls(jsonb_build_object(
                                 'activity_id', v_first_activity, 'lead_id', v_first_lead, 'contact_id', v_first_contact)))
                          else '{}'::jsonb end,
                v_at, v_route.user_id)
        returning id into v_activity;
        if v_first_activity is null then
          v_first_activity := v_activity;
          v_first_lead := v_rec.lead_id;
          v_first_contact := v_rec.contact_id;
        end if;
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
    if v_route.kind = 'shared' then
      -- EML-07: the conversation goes to a member by the inbox's own assignment (its own exception block: never fails the email)
      perform app.shared_inbox_assign(v_route.organization_id, v_local, case when v_contact is null then v_lead end, v_contact);
    end if;
    if v_route.kind = 'reply' then
      -- owner (783) א: the reply also goes to the person's own mailbox (its own exception block; counted when nobody)
      -- owners (806) א, (808) ג: the customer's address goes with it as the forward's Reply-To (judged at compose)
      perform app.email_reply_forward_send(v_route.organization_id, v_message, v_route.job_id,
                                           encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex'),
                                           null, null, null, null, v_aligned, coalesce(v_reply, v_from));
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

notify pgrst, 'reload schema';
