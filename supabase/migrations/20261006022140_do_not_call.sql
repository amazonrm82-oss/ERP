-- =============================================================================
-- CNS-12: an internal "אל תתקשר" mark for a lead's or contact's phone (owner's answer 1140 א, 1 January 2027)
-- =============================================================================
-- Only the internal mark: no check against the government registry (that waits until the owner arranges access).
-- Privacy capability: open on every plan (no plan key).
--
-- The mark IS the CNS-06 blocklist, channel 'phone' ("שיחות טלפון"), which already existed: a hash of the number only
-- (app.consent_address_hash with consent_hash_key, the business id in the input), waiting in app.consent_blocklist_pending
-- while the key is missing, the same "listed" rule (app.consent_listed), the same lock, cap and audit. No new table. A
-- number counts as marked while an active entry of the business covers it on channel 'phone' or 'all' (an owner's
-- "every channel" entry includes calls, as CNS-06 always said).
--
-- * public.do_not_call_mark(org, kind, id, reason): whoever may EDIT the lead or contact (app.can_edit_record, the
--   PRM-03 edit scope app.my_record_edit_ok, app.can_write, a writable business, a record not in the bin) marks its
--   primary phone (phone_e164). One 'phone' entry with the person's reason (the CNS-06 closed list); an existing
--   active entry of the number on 'phone' or 'all' answers 'exists' and adds nothing; an unsubscribe link's own entry
--   (marketing only) does not count and is superseded as consent_blocklist_add_noted does. Within the owners' 100,000.
--   Audit: the usual consent_blocklist_add entry (codes only) and one do_not_call_mark entry on the record (so a privacy
--   erasure of the person erases it with the rest of the record's history). Never the number.
-- * public.do_not_call_unmark(org, kind, id, reason): owners and admins only (the blocklist's removal rule): removes
--   the number's active 'phone' entries through public.consent_blocklist_remove (its audit and its link restore), writes
--   do_not_call_unmark on the record, and says whether the number is still covered by an 'all' entry (removed only on
--   the blocklist page, because it also stops SMS and WhatsApp).
-- * public.do_not_call_records(org, kind, ids): INVOKER, at most 200 ids (hint do_not_call:too_many): the ids among
--   those whose primary phone is marked, read under the caller's own RLS (so only records they read, custom roles,
--   deputies and shares included), plus SPD-01's offered unowned leads through app.do_not_call_unowned. The answer
--   is per record the caller reads, never per number, so the list cannot be searched with it (as consent_record_blocks).
--   Display only: the call buttons ask before dialling; nothing here decides a send.
-- Every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- Is this number marked "do not call" in this business? (server helper; schema app is not in the API)
-- ----------------------------------------------------------------------------
create or replace function app.do_not_call_listed(p_org uuid, p_phone_e164 text) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_hash text;
begin
  if p_org is null or p_phone_e164 is null or btrim(p_phone_e164) = '' then
    return false;
  end if;
  if app.consent_key_present() then
    v_hash := app.consent_address_hash(p_org, 'phone', p_phone_e164, 1::smallint);
  end if;
  -- app.consent_listed answers a signed-in person only about their own businesses
  return coalesce(app.consent_listed(p_org, 'phone', v_hash, p_phone_e164), false);
end;
$$;
revoke all on function app.do_not_call_listed(uuid, text) from public, anon;
-- public.do_not_call_records is security invoker; schema app is not in the API
grant execute on function app.do_not_call_listed(uuid, text) to authenticated, service_role;

-- SPD-01: a lead offered to take (unowned) is read through narrow definers, not RLS; the same rule here
create or replace function app.do_not_call_unowned(p_org uuid, p_id uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(app.unowned_lead_visible(p_org, p_id), false) and exists (
    select 1 from public.leads l
     where l.organization_id = p_org and l.id = p_id and l.phone_e164 is not null
       and app.do_not_call_listed(p_org, l.phone_e164));
$$;
revoke all on function app.do_not_call_unowned(uuid, uuid) from public, anon;
grant execute on function app.do_not_call_unowned(uuid, uuid) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Which of these records have a marked primary phone (the caller's RLS decides what is read)
-- ----------------------------------------------------------------------------
create or replace function public.do_not_call_records(p_org uuid, p_kind text, p_ids uuid[])
returns setof uuid
language plpgsql stable
set search_path = ''
as $$
begin
  if p_org is null or p_kind is null or p_kind not in ('lead', 'contact') or coalesce(cardinality(p_ids), 0) = 0 then
    return;
  end if;
  if cardinality(p_ids) > 200 then
    raise exception 'too many records' using errcode = 'P0001', hint = 'do_not_call:too_many';
  end if;
  if p_kind = 'lead' then
    return query
      select l.id from public.leads l
       where l.organization_id = p_org and l.id = any (p_ids) and l.phone_e164 is not null
         and app.do_not_call_listed(p_org, l.phone_e164)
      union
      select u.id from unnest(p_ids) as u (id)
       where u.id is not null and app.do_not_call_unowned(p_org, u.id);
  else
    return query
      select c.id from public.contacts c
       where c.organization_id = p_org and c.id = any (p_ids) and c.phone_e164 is not null
         and app.do_not_call_listed(p_org, c.phone_e164);
  end if;
end;
$$;
revoke all on function public.do_not_call_records(uuid, text, uuid[]) from public, anon;
grant execute on function public.do_not_call_records(uuid, text, uuid[]) to authenticated;

-- ----------------------------------------------------------------------------
-- Mark a record's phone "do not call"
-- ----------------------------------------------------------------------------
create or replace function public.do_not_call_mark(p_org uuid, p_kind text, p_id uuid, p_reason text default 'person_request')
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_creator uuid;
  v_deleted timestamptz;
  v_phone text;
  v_found boolean := false;
  v_hash text;
  v_id uuid;
begin
  if auth.uid() is null or p_org is null or p_id is null or p_kind is null or p_kind not in ('lead', 'contact') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_kind = 'lead' then
    select l.owner_id, l.team_id, l.created_by, l.deleted_at, l.phone_e164, true
      into v_owner, v_team, v_creator, v_deleted, v_phone, v_found
      from public.leads l where l.organization_id = p_org and l.id = p_id;
  else
    select c.owner_id, c.team_id, c.created_by, c.deleted_at, c.phone_e164, true
      into v_owner, v_team, v_creator, v_deleted, v_phone, v_found
      from public.contacts c where c.organization_id = p_org and c.id = p_id;
  end if;
  -- the same answer whether the record is missing, in the bin or not the caller's to edit
  if not coalesce(v_found, false) or v_deleted is not null
     or not coalesce(app.can_write(p_org), false) or not coalesce(app.org_writable(p_org), false)
     or not coalesce(app.can_edit_record(p_org, v_owner, v_team), false)
     or not coalesce(app.my_record_edit_ok(p_org, p_kind, v_owner, v_team, v_creator, null), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_phone is null then
    raise exception 'the record has no phone' using errcode = 'P0001', hint = 'do_not_call:no_phone';
  end if;
  if p_reason is null or p_reason not in ('person_request', 'complaint', 'legal', 'not_the_person', 'other') then
    raise exception 'pick a reason' using errcode = 'P0001', hint = 'consent_blocklist:reason';
  end if;

  -- the blocklist's own business lock (consent_blocklist_add_noted and the opt-out paths take the same)
  perform pg_advisory_xact_lock(hashtextextended('consent_blocklist:' || p_org::text, 0));
  if app.consent_key_present() then
    v_hash := app.consent_address_hash(p_org, 'phone', v_phone, 1::smallint);
  end if;
  -- already marked: an active entry of the number on 'phone' or 'all' (an unsubscribe link's own entry is marketing only)
  if exists (
    select 1 from public.consent_blocklist b
     where b.organization_id = p_org and b.removed_at is null and b.kind = 'phone' and b.channel in ('all', 'phone')
       and b.reason <> 'unsubscribe_link'
       and ((v_hash is not null and b.address_hash = v_hash)
            or (b.address_hash is null and exists (select 1 from app.consent_blocklist_pending p
                                                    where p.entry_id = b.id and p.organization_id = p_org and p.value = v_phone)))) then
    return jsonb_build_object('status', 'exists');
  end if;
  -- the owners' 100,000 (entries the customer's own replies and links added are not counted, as consent_blocklist_add_noted)
  if (select count(*) from public.consent_blocklist b
       where b.organization_id = p_org and b.removed_at is null and b.reason not in ('sms_reply', 'whatsapp_reply', 'unsubscribe_link'))
     + 1 > 100000 then
    raise exception 'the blocklist is full' using errcode = 'P0001', hint = 'consent_blocklist:max';
  end if;

  v_id := gen_random_uuid();
  if v_hash is null then
    -- no key: the number waits (schema app, no API access) until the backfill hashes it
    insert into app.consent_blocklist_pending (entry_id, organization_id, kind, value) values (v_id, p_org, 'phone', v_phone);
  end if;
  perform app.consent_blocklist_supersede_link(p_org, 'phone', 'phone', v_hash);
  insert into public.consent_blocklist (id, organization_id, kind, channel, address_hash, reason, added_by)
  values (v_id, p_org, 'phone', 'phone', v_hash, p_reason, auth.uid());

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'consent_blocklist_add', 'consent_blocklist', null,
          jsonb_build_object('channel', 'phone', 'reason', p_reason, 'added', 1, 'existing', 0, 'source', 'record'));
  -- on the record, codes only: erased with the rest of the person's history
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'do_not_call_mark', case when p_kind = 'lead' then 'leads' else 'contacts' end, p_id,
          jsonb_build_object('reason', p_reason));
  return jsonb_build_object('status', 'marked');
end;
$$;
revoke all on function public.do_not_call_mark(uuid, text, uuid, text) from public, anon;
grant execute on function public.do_not_call_mark(uuid, text, uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- Remove the mark (owners and admins, as every blocklist removal)
-- ----------------------------------------------------------------------------
create or replace function public.do_not_call_unmark(p_org uuid, p_kind text, p_id uuid, p_reason text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_creator uuid;
  v_phone text;
  v_found boolean := false;
  v_hash text;
  v_entry uuid;
  v_removed integer := 0;
begin
  if auth.uid() is null or p_org is null or p_id is null or p_kind is null or p_kind not in ('lead', 'contact')
     or not coalesce(app.is_admin(p_org), false) or not coalesce(app.org_writable(p_org), false) then
    raise exception 'owners and admins only' using errcode = '42501';
  end if;
  if p_kind = 'lead' then
    select l.owner_id, l.team_id, l.created_by, l.phone_e164, true into v_owner, v_team, v_creator, v_phone, v_found
      from public.leads l where l.organization_id = p_org and l.id = p_id;
  else
    select c.owner_id, c.team_id, c.created_by, c.phone_e164, true into v_owner, v_team, v_creator, v_phone, v_found
      from public.contacts c where c.organization_id = p_org and c.id = p_id;
  end if;
  if not coalesce(v_found, false) or not coalesce(app.can_read_record(p_org, v_owner, v_team), false)
     or not coalesce(app.my_record_scope_ok(p_org, p_kind, 'view', v_owner, v_team, v_creator, null), false) then
    raise exception 'owners and admins only' using errcode = '42501';
  end if;
  if v_phone is null then
    raise exception 'the record has no phone' using errcode = 'P0001', hint = 'do_not_call:no_phone';
  end if;
  if p_reason is null or p_reason not in ('added_by_mistake', 'person_consented', 'other') then
    raise exception 'pick a reason' using errcode = 'P0001', hint = 'consent_blocklist:removed_reason';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('consent_blocklist:' || p_org::text, 0));
  if app.consent_key_present() then
    v_hash := app.consent_address_hash(p_org, 'phone', v_phone, 1::smallint);
  end if;
  for v_entry in
    select b.id from public.consent_blocklist b
     where b.organization_id = p_org and b.removed_at is null and b.kind = 'phone' and b.channel = 'phone'
       and ((v_hash is not null and b.address_hash = v_hash)
            or (b.address_hash is null and exists (select 1 from app.consent_blocklist_pending p
                                                    where p.entry_id = b.id and p.organization_id = p_org and p.value = v_phone)))
     order by b.created_at, b.id
  loop
    -- the one removal path: its audit entry and its restore of a superseded link entry
    perform public.consent_blocklist_remove(p_org, v_entry, p_reason);
    v_removed := v_removed + 1;
  end loop;
  if v_removed > 0 then
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (p_org, auth.uid(), 'do_not_call_unmark', case when p_kind = 'lead' then 'leads' else 'contacts' end, p_id,
            jsonb_build_object('removed_reason', p_reason));
  end if;
  return jsonb_build_object('removed', v_removed, 'still_listed', app.do_not_call_listed(p_org, v_phone));
end;
$$;
revoke all on function public.do_not_call_unmark(uuid, text, uuid, text) from public, anon;
grant execute on function public.do_not_call_unmark(uuid, text, uuid, text) to authenticated;

notify pgrst, 'reload schema';
