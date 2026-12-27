-- =============================================================================
-- PRV-03, owner (978) ב: the files of the person's projects in the removal
-- =============================================================================
-- Owner, 27 December 2026, answer (978) ב: "חוזה ותוכנית של הלקוח הם מידע עליו; מי שמוחק צריך לראות אותם ולהחליט".
-- * app.person_erase_project_files(org, contacts) (definer, no grants): the files of the projects that name one of the
--   person's contacts (a project names a contact, a company or a deal, never a lead), confirmed or waiting, that the caller
--   reads (the project's select rule app.can_read_record and its deal's narrowing
--   app.project_deal_scope_ok 'view', as projects_select and projects_deal_scope_select). The caller is an owner or admin
--   (app.person_erase_allowed), so in practice every such file.
-- * public.privacy_erase_preview (020530's body) answers `project_files` [{id, name, project_id, project_name, created_at}]
--   and counts.project_files (at most 500 listed; project_files_truncated says there are more).
-- * public.privacy_erase_person (020725's body) takes p_project_files (a list of file ids, default empty, at most 500): each
--   must be in that list (else 22023, hint person_erase:project_file); the ticked ones are removed in the same erasure,
--   before the contacts, through app.person_erase_project_files_drop (20261006021746_person_erase_project_files_drop.sql,
--   TO BE PASTED BY HAND; it deletes rows; files_after_delete queues their objects for the nightly cleanup), and their audit
--   entries are erased. Until that file is pasted a removal with ticked files is refused (hint
--   person_erase:files_unavailable); without ticked files it runs as before. Unticked files stay (their project loses the
--   contact link when the contact is purged). The person_erase entry gains counts.project_files (a count only).
--   The 7-argument signature is retired as app.privacy_erase_person_021745_retired (no grants).
-- No statement starts with drop; this file deletes nothing; every statement is safe to run twice.

create or replace function app.person_erase_project_files(p_org uuid, p_contacts uuid[])
returns table (file_id uuid)
language sql stable security definer
set search_path = ''
as $$
  select fi.id
    from public.projects pj
    join public.files fi on fi.organization_id = pj.organization_id and fi.project_id = pj.id
   where pj.organization_id = p_org
     and pj.contact_id = any (coalesce(p_contacts, '{}'))
     and coalesce(app.can_read_record(pj.organization_id, pj.owner_id, pj.team_id), false)
     and (pj.deal_id is null
          or (not app.my_role_limited() and not app.my_pipeline_limited())
          or coalesce(app.project_deal_scope_ok(pj.organization_id, pj.deal_id, 'view'), false));
$$;
revoke all on function app.person_erase_project_files(uuid, uuid[]) from public, anon, authenticated, service_role;

do $$
begin
  if to_regprocedure('public.privacy_erase_person(uuid, text, uuid, jsonb, text, jsonb, boolean)') is not null then
    if to_regprocedure('app.privacy_erase_person_021745_retired(uuid, text, uuid, jsonb, text, jsonb, boolean)') is null then
      alter function public.privacy_erase_person(uuid, text, uuid, jsonb, text, jsonb, boolean) rename to privacy_erase_person_021745_retired;
      alter function public.privacy_erase_person_021745_retired(uuid, text, uuid, jsonb, text, jsonb, boolean) set schema app;
      revoke all on function app.privacy_erase_person_021745_retired(uuid, text, uuid, jsonb, text, jsonb, boolean)
        from public, anon, authenticated, service_role;
    else
      -- a re-run of 020725 made the old form again while the retired copy exists: leave it without a grant
      revoke all on function public.privacy_erase_person(uuid, text, uuid, jsonb, text, jsonb, boolean)
        from public, anon, authenticated, service_role;
    end if;
  end if;
end;
$$;

-- 020530's body; owner (978) ב: project_files and counts.project_files
create or replace function public.privacy_erase_preview(p_org uuid, p_type text, p_id uuid, p_extra jsonb default '[]'::jsonb)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_seed_leads uuid[];
  v_seed_contacts uuid[];
  v_leads uuid[];
  v_contacts uuid[];
  v_tokens text[];
  v_matches jsonb;
  v_truncated boolean;
begin
  perform app.person_erase_allowed(p_org);
  if p_type not in ('leads', 'contacts') then
    raise exception 'a lead or a contact' using errcode = '22023';
  end if;
  select coalesce(array_agg(s.record_id) filter (where s.record_type = 'leads'), '{}'),
         coalesce(array_agg(s.record_id) filter (where s.record_type = 'contacts'), '{}')
    into v_seed_leads, v_seed_contacts
    from app.person_erase_set(p_org, p_type, p_id) s;
  if not (p_id = any (case p_type when 'leads' then v_seed_leads else v_seed_contacts end)) then
    raise exception 'not found' using errcode = 'P0002';
  end if;
  select coalesce(array_agg(f.record_id) filter (where f.record_type = 'leads'), '{}'),
         coalesce(array_agg(f.record_id) filter (where f.record_type = 'contacts'), '{}')
    into v_leads, v_contacts
    from app.person_erase_full(p_org, p_type, p_id, p_extra) f;
  v_tokens := app.person_erase_name_tokens(p_org, v_leads, v_contacts);
  with offer_all as materialized (
         select f.record_type, f.record_id, f.via, f.shared from app.person_erase_offered(p_org, v_seed_leads, v_seed_contacts) f
       ),
       offer as materialized (
         select a.* from offer_all a order by a.record_type, a.record_id limit 200
       ),
       fam as materialized (
         select o.record_type, o.record_id, r.record_type as st, r.record_id as sid
           from offer o cross join lateral app.person_erase_set(p_org, o.record_type, o.record_id) r
       )
  select coalesce((select jsonb_agg(jsonb_build_object(
                                  'type', x.record_type, 'id', x.record_id, 'via', x.via, 'shared', x.shared,
                                  'family', x.family, 'relatives', x.relatives, 'preselect', x.preselect,
                                  'name', case x.record_type
                                            when 'leads' then (select l.full_name from public.leads l where l.organization_id = p_org and l.id = x.record_id)
                                            else (select c.full_name from public.contacts c where c.organization_id = p_org and c.id = x.record_id) end)
                                order by x.record_type, x.record_id)
                           from (select p.*, bool_and(p.shared <= 2 and p.relatives = 0) over (partition by p.family) as preselect
                                   from (select o.record_type, o.record_id, o.via, o.shared,
                                                (select min(f.sid::text) from fam f where f.record_type = o.record_type and f.record_id = o.record_id) as family,
                                                (select count(*)::integer from fam f
                                                  where f.record_type = o.record_type and f.record_id = o.record_id
                                                    and not (f.sid = any (v_seed_leads || v_seed_contacts))
                                                    and not exists (select 1 from offer oo where oo.record_type = f.st and oo.record_id = f.sid)) as relatives
                                           from offer o) p) x), '[]'::jsonb),
         (select count(*) > 200 from offer_all)
    into v_matches, v_truncated;

  return jsonb_build_object(
    'people', jsonb_build_object(
      'leads', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'name', l.full_name, 'in_bin', l.deleted_at is not null) order by l.created_at, l.id)
                           from public.leads l where l.organization_id = p_org and l.id = any (v_leads)), '[]'::jsonb),
      'contacts', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.full_name, 'in_bin', c.deleted_at is not null) order by c.created_at, c.id)
                              from public.contacts c where c.organization_id = p_org and c.id = any (v_contacts)), '[]'::jsonb)),
    -- offered against the person's own set: at most 200 (matches_truncated says there are more). Records of one conversion
    -- family (a lead and the contact it became, and every lead converted into that contact) share `family` and are ticked
    -- together by the window. A family is preselected only when each of its addresses is shared by at most two records
    -- outside the set and ticking it takes no record that is not offered (`relatives`).
    'matches', v_matches,
    'matches_truncated', v_truncated,
    'counts', jsonb_build_object(
      'leads', cardinality(v_leads),
      'contacts', cardinality(v_contacts),
      'channels', (select count(*) from public.contact_channels ch where ch.organization_id = p_org and ch.contact_id = any (v_contacts)),
      'files', (select count(*) from public.files fi
                 where fi.organization_id = p_org and (fi.lead_id = any (v_leads) or fi.contact_id = any (v_contacts))),
      'inquiries', (select count(*) from public.form_submissions s where s.organization_id = p_org and s.lead_id = any (v_leads)),
      'meetings', (select count(*) from public.meetings m
                    where m.organization_id = p_org and (m.lead_id = any (v_leads) or m.contact_id = any (v_contacts))),
      'activities', (select count(*) from public.activities a
                      where a.organization_id = p_org and (a.lead_id = any (v_leads) or a.contact_id = any (v_contacts))),
      'project_files', (select count(*) from app.person_erase_project_files(p_org, v_contacts))),
    -- owner (978) ב: the files of the projects of the person's contacts (a project names a contact, never a lead), those the
    -- caller reads (the project's read rule and its deal's narrowing); the window lets the caller tick which to remove
    -- at most 500 (project_files_truncated says there are more), as many as one erasure may tick
    'project_files', coalesce((select jsonb_agg(jsonb_build_object(
                                     'id', y.id, 'name', y.name, 'project_id', y.project_id, 'project_name', y.project_name,
                                     'created_at', y.created_at)
                                   order by y.project_name, y.created_at, y.id)
                              from (select fi.id, fi.name, pj.id as project_id, pj.name as project_name, fi.created_at
                                      from app.person_erase_project_files(p_org, v_contacts) x
                                      join public.files fi on fi.organization_id = p_org and fi.id = x.file_id
                                      join public.projects pj on pj.organization_id = p_org and pj.id = fi.project_id
                                     order by pj.name, fi.created_at, fi.id
                                     limit 500) y), '[]'::jsonb),
    'project_files_truncated', (select count(*) > 500 from app.person_erase_project_files(p_org, v_contacts)),
    'deals', coalesce((select jsonb_agg(jsonb_build_object(
                                'id', d.id, 'name', d.name,
                                'must_rename', app.person_erase_name_hit(d.name, v_tokens),
                                'suggested', app.person_erase_deal_suggestion(p_org, d.id))
                              order by d.created_at, d.id)
                         from public.deals d
                        where d.organization_id = p_org
                          and d.id in (select k.deal_id from app.person_erase_kept_deals(p_org, v_leads, v_contacts) k)), '[]'::jsonb));
end;
$$;
revoke all on function public.privacy_erase_preview(uuid, text, uuid, jsonb) from public, anon;
grant execute on function public.privacy_erase_preview(uuid, text, uuid, jsonb) to authenticated;

-- 020725's body; owner (978) ב: p_project_files (checked, removed through the pasted helper, their audit erased, counted)
create or replace function public.privacy_erase_person(p_org uuid, p_type text, p_id uuid, p_extra jsonb, p_reason text,
                                                       p_deal_names jsonb default '{}'::jsonb,
                                                       p_person_request boolean default true,
                                                       p_project_files jsonb default '[]'::jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_leads uuid[];
  v_contacts uuid[];
  v_tokens text[];
  v_kept uuid[];
  v_deal record;
  v_key text;
  v_name text;
  v_meetings uuid[];
  v_id uuid;
  v_inquiries integer := 0;
  v_leads_n integer := 0;
  v_contacts_n integer := 0;
  v_renamed integer := 0;
  -- RVW-46: the deals this call renamed
  v_renamed_ids uuid[] := '{}';
  -- RVW-46 follow-up: one earlier name of a renamed deal
  v_old_name text;
  v_paused boolean := false;
  v_counts jsonb;
  v_deleted jsonb;
  -- owner (978) ב: the project files the caller ticked
  v_files uuid[] := '{}';
  v_files_n integer := 0;
  v_item jsonb;
  v_allowed uuid[];
begin
  perform app.person_erase_allowed(p_org);
  if p_type not in ('leads', 'contacts') then
    raise exception 'a lead or a contact' using errcode = '22023';
  end if;
  if v_reason is null or char_length(v_reason) > 500 then
    raise exception 'a reason is required' using errcode = 'P0001', hint = 'person_erase:reason';
  end if;
  if p_deal_names is not null and jsonb_typeof(p_deal_names) <> 'object' then
    raise exception 'deal names are an object' using errcode = '22023', hint = 'person_erase:deal_name';
  end if;

  if p_project_files is null or jsonb_typeof(p_project_files) <> 'array' or jsonb_array_length(p_project_files) > 500 then
    raise exception 'project files are a list' using errcode = '22023', hint = 'person_erase:project_file';
  end if;

  -- the set, read once and locked
  select coalesce(array_agg(f.record_id order by f.record_id) filter (where f.record_type = 'leads'), '{}'),
         coalesce(array_agg(f.record_id order by f.record_id) filter (where f.record_type = 'contacts'), '{}')
    into v_leads, v_contacts
    from app.person_erase_full(p_org, p_type, p_id, p_extra) f;
  if not (p_id = any (case p_type when 'leads' then v_leads else v_contacts end)) then
    raise exception 'not found' using errcode = 'P0002';
  end if;
  perform 1 from public.leads l where l.organization_id = p_org and l.id = any (v_leads) order by l.id for update;
  perform 1 from public.contacts c where c.organization_id = p_org and c.id = any (v_contacts) order by c.id for update;
  -- linked meanwhile: retry
  if exists (select 1 from app.person_erase_full(p_org, p_type, p_id, p_extra) f
              where not (f.record_id = any (v_leads || v_contacts))) then
    raise exception 'the records changed' using errcode = '40001', hint = 'person_erase:changed';
  end if;

  -- owner (978) ב: each ticked file must be a file of a project of the person's contacts that the caller reads (the preview's
  -- list); the rest stay. Locked before they are removed.
  select coalesce(array_agg(x.file_id), '{}') into v_allowed from app.person_erase_project_files(p_org, v_contacts) x;
  for v_item in select value from jsonb_array_elements(p_project_files) loop
    if jsonb_typeof(v_item) <> 'string'
       or (v_item #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or not ((v_item #>> '{}')::uuid = any (v_allowed)) then
      raise exception 'not a project file of the person' using errcode = '22023', hint = 'person_erase:project_file';
    end if;
    if not ((v_item #>> '{}')::uuid = any (v_files)) then
      v_files := v_files || (v_item #>> '{}')::uuid;
    end if;
  end loop;
  if cardinality(v_files) > 0 then
    perform 1 from public.files fi where fi.organization_id = p_org and fi.id = any (v_files) order by fi.id for update;
    if to_regprocedure('app.person_erase_project_files_drop(uuid, uuid[])') is null then
      raise exception 'removing project files is not available yet' using errcode = 'P0001', hint = 'person_erase:files_unavailable';
    end if;
  end if;

  -- kept deals: a deal that holds the person's name must be renamed, to a name that does not
  v_tokens := app.person_erase_name_tokens(p_org, v_leads, v_contacts);
  select coalesce(array_agg(k.deal_id), '{}') into v_kept from app.person_erase_kept_deals(p_org, v_leads, v_contacts) k;
  for v_key in select jsonb_object_keys(coalesce(p_deal_names, '{}'::jsonb)) loop
    if v_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or not (v_key::uuid = any (v_kept)) then
      raise exception 'not a deal that stays' using errcode = '22023', hint = 'person_erase:deal_name';
    end if;
  end loop;
  for v_deal in select d.id, d.name from public.deals d where d.organization_id = p_org and d.id = any (v_kept) order by d.id for update loop
    v_name := nullif(btrim(coalesce(p_deal_names ->> v_deal.id::text, '')), '');
    if v_name is null then
      if app.person_erase_name_hit(v_deal.name, v_tokens) then
        raise exception 'the deal''s name holds the person''s name' using errcode = 'P0001', hint = 'person_erase:deal_name';
      end if;
      continue;
    end if;
    if char_length(v_name) > 200 or app.person_erase_name_hit(v_name, v_tokens) then
      raise exception 'not a usable deal name' using errcode = 'P0001', hint = 'person_erase:deal_name';
    end if;
    if v_name is distinct from v_deal.name then
      update public.deals d set name = v_name where d.organization_id = p_org and d.id = v_deal.id;
      v_renamed := v_renamed + 1;
      v_renamed_ids := v_renamed_ids || v_deal.id;
    end if;
  end loop;
  -- RVW-46 follow-up: the notices of those deals say the new name instead of any name the deal had, read from its history
  -- before that is erased below (the rename just made is in it as name.old)
  for v_deal in select d.id, d.name from public.deals d where d.organization_id = p_org and d.id = any (v_renamed_ids) loop
    for v_old_name in
      select n.name from (
        select a.changes -> 'name' ->> 'old' as name from public.audit_log a
         where a.organization_id = p_org and a.entity_type = 'deals' and a.entity_id = v_deal.id
        union
        select a.changes -> 'name' ->> 'new' from public.audit_log a
         where a.organization_id = p_org and a.entity_type = 'deals' and a.entity_id = v_deal.id
        union
        select a.changes ->> 'name' from public.audit_log a
         where a.organization_id = p_org and a.entity_type = 'deals' and a.entity_id = v_deal.id
           and jsonb_typeof(a.changes -> 'name') = 'string'
      ) n
       -- only a name that held the person's name (a generic earlier name such as "עסקה" stays, or "עסקה הוקצתה לכם"
       -- would change and lose FLD-10's redraw); a name inside the new one is left too, or the new name would repeat
       where n.name is not null and btrim(n.name) <> '' and strpos(v_deal.name, n.name) = 0
         and app.person_erase_name_hit(n.name, v_tokens)
       order by char_length(n.name) desc, n.name
    loop
      update public.notifications x
         set title = left(replace(x.title, v_old_name, v_deal.name), 200),
             body = replace(x.body, v_old_name, v_deal.name)
       where x.organization_id = p_org and x.entity_type = 'deal' and x.entity_id = v_deal.id
         and (strpos(x.title, v_old_name) > 0 or strpos(coalesce(x.body, ''), v_old_name) > 0);
    end loop;
  end loop;
  -- RVW-46: the history of those deals keeps no name they had (the rename just made included); other entries stay
  update public.audit_log a set changes = '{"erased": true}'::jsonb
   where a.organization_id = p_org and a.entity_type = 'deals' and a.entity_id = any (v_renamed_ids)
     and a.changes ? 'name';

  -- meetings stay without the person's details
  with changed as (
    update public.meetings m
       set title = 'פגישה (לקוח נמחק)', description = null, location = null, outcome = null, lead_id = null, contact_id = null
     where m.organization_id = p_org and (m.lead_id = any (v_leads) or m.contact_id = any (v_contacts))
    returning m.id
  )
  select coalesce(array_agg(c.id), '{}') into v_meetings from changed c;
  update public.audit_log a set changes = '{"erased": true}'::jsonb
   where a.organization_id = p_org and a.entity_type = 'meetings' and a.entity_id = any (v_meetings)
     and a.changes is distinct from '{"erased": true}'::jsonb;
  update public.notifications n set title = 'פגישה (לקוח נמחק)', body = null
   where n.organization_id = p_org and n.entity_type = 'meeting' and n.entity_id = any (v_meetings);

  v_counts := jsonb_build_object(
    'channels', (select count(*) from public.contact_channels ch where ch.organization_id = p_org and ch.contact_id = any (v_contacts)),
    'files', (select count(*) from public.files fi where fi.organization_id = p_org and (fi.lead_id = any (v_leads) or fi.contact_id = any (v_contacts))));

  -- owner (978) ב: the ticked project files go now, while their projects still name the person's contact: the rows through
  -- the pasted app.person_erase_project_files_drop (their objects queued for the nightly cleanup by files_after_delete),
  -- and their audit entries (the file names) erased
  if cardinality(v_files) > 0 then
    execute 'select app.person_erase_project_files_drop($1, $2)' into v_files_n using p_org, v_files;
    update public.audit_log a set changes = '{"erased": true}'::jsonb
     where a.organization_id = p_org and a.entity_type = 'files' and a.entity_id = any (v_files)
       and a.changes is distinct from '{"erased": true}'::jsonb;
  end if;

  -- the form inquiries of the person's leads, then the leads and contacts (binned, then deleted for good): the one helper
  -- that deletes rows, app.person_erase_delete_rows (20261006020535_person_erase.sql, pasted by the owner)
  v_deleted := app.person_erase_delete_rows(p_org, v_leads, v_contacts);
  v_inquiries := (v_deleted ->> 'inquiries')::integer;
  v_leads_n := (v_deleted ->> 'leads')::integer;
  v_contacts_n := (v_deleted ->> 'contacts')::integer;

  -- erased from the audit log
  foreach v_id in array v_leads loop
    if public.audit_erase_request(p_org, 'leads', v_id, coalesce(p_person_request, true)) = -1 then
      v_paused := true;
    end if;
  end loop;
  foreach v_id in array v_contacts loop
    if public.audit_erase_request(p_org, 'contacts', v_id, coalesce(p_person_request, true)) = -1 then
      v_paused := true;
    end if;
  end loop;

  v_counts := v_counts || jsonb_build_object('leads', v_leads_n, 'contacts', v_contacts_n, 'inquiries', v_inquiries,
                                             'meetings', cardinality(v_meetings), 'deals_renamed', v_renamed,
                                             'project_files', coalesce(v_files_n, 0));
  -- the action itself: no record id or name, only why and how much
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'person_erase', 'person_erase', null,
          jsonb_build_object('reason', v_reason, 'person_request', coalesce(p_person_request, true), 'counts', v_counts));

  return v_counts || jsonb_build_object('paused', v_paused);
end;
$$;
revoke all on function public.privacy_erase_person(uuid, text, uuid, jsonb, text, jsonb, boolean, jsonb) from public, anon;
grant execute on function public.privacy_erase_person(uuid, text, uuid, jsonb, text, jsonb, boolean, jsonb) to authenticated;

notify pgrst, 'reload schema';
