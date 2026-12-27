-- =============================================================================
-- Owner (991) ב: managers enroll records in a sequence, only records they read
-- =============================================================================
-- public.sequence_enroll and public.sequence_unenroll (021803's bodies): owners, admins and managers of a writable business
-- (app.campaigns_writable). Every id is judged as before (a live record of the sequence's type the caller reads by
-- app.can_read_record and the PRM-03 view scope, the segment's rule), so a manager enrolls only records the manager reads;
-- a manager stops only an enrollment of such a record (anything else answers not found). Starting, pausing and archiving a
-- sequence (public.sequence_set_status) stay with owners and admins. Safe to run twice; no statement starts with drop, no
-- row is deleted.

create or replace function public.sequence_enroll(p_org uuid, p_sequence uuid, p_ids uuid[], p_segment uuid default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_s public.sequences;
  v_seg public.segments;
  v_id uuid;
  v_added integer := 0;
  v_skipped integer := 0;
  v_ok boolean;
  v_status uuid;
  v_total integer;
begin
  -- owner (991) ב: owners, admins and managers of a writable business enroll (managers only records they read, below)
  if p_org is null or p_sequence is null or not coalesce(app.campaigns_writable(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'campaigns'), false) then
    raise exception 'campaigns are not in the plan' using errcode = 'P0001', hint = 'feature:campaigns';
  end if;
  if coalesce(cardinality(p_ids), 0) > 1000 then
    raise exception 'at most 1,000 at a time' using errcode = '22023', hint = 'sequence:too_many';
  end if;
  select * into v_s from public.sequences s where s.organization_id = p_org and s.id = p_sequence for update;
  if v_s.id is null then
    raise exception 'sequence not found' using errcode = 'P0001', hint = 'sequence:not_found';
  end if;
  if v_s.status <> 'active' then
    raise exception 'the sequence is not active' using errcode = 'P0001', hint = 'sequence:not_active';
  end if;
  if p_segment is not null then
    select * into v_seg from public.segments g where g.organization_id = p_org and g.id = p_segment;
    if v_seg.id is null or v_seg.object_type <> v_s.object_type then
      raise exception 'the segment does not fit the sequence' using errcode = 'P0001', hint = 'sequence:segment';
    end if;
  end if;
  foreach v_id in array (select coalesce(array_agg(distinct x), '{}'::uuid[]) from unnest(coalesce(p_ids, '{}'::uuid[])) x) loop
    v_ok := false;
    v_status := null;
    if v_s.object_type = 'lead' then
      select true, l.status_id into v_ok, v_status from public.leads l
       where l.organization_id = p_org and l.id = v_id and l.deleted_at is null and l.converted_at is null
         and app.can_read_record(p_org, l.owner_id, l.team_id)
         and app.my_record_scope_ok(p_org, 'lead', 'view', l.owner_id, l.team_id, l.created_by, null);
    else
      select true into v_ok from public.contacts c
       where c.organization_id = p_org and c.id = v_id and c.deleted_at is null
         and app.can_read_record(p_org, c.owner_id, c.team_id)
         and app.my_record_scope_ok(p_org, 'contact', 'view', c.owner_id, c.team_id, c.created_by, null);
    end if;
    if coalesce(v_ok, false) and v_seg.id is not null then
      if v_seg.kind = 'static' then
        v_ok := exists (select 1 from public.segment_members m
                         where m.organization_id = p_org and m.segment_id = v_seg.id
                           and ((v_s.object_type = 'lead' and m.lead_id = v_id) or (v_s.object_type = 'contact' and m.contact_id = v_id)));
      else
        -- (971) א: cannot judge = not enrolled
        v_ok := coalesce(app.segment_filter_holds(p_org, v_seg.object_type, v_seg.filter, v_id, auth.uid(), now()), false);
      end if;
    end if;
    if not coalesce(v_ok, false) then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    if v_s.object_type = 'lead' then
      insert into public.sequence_enrollments (organization_id, sequence_id, lead_id, baseline_status_id, enrolled_by)
      values (p_org, p_sequence, v_id, v_status, auth.uid())
      on conflict (sequence_id, lead_id) where lead_id is not null and status = 'active' do nothing;
    else
      insert into public.sequence_enrollments (organization_id, sequence_id, contact_id, enrolled_by)
      values (p_org, p_sequence, v_id, auth.uid())
      on conflict (sequence_id, contact_id) where contact_id is not null and status = 'active' do nothing;
    end if;
    if found then
      v_added := v_added + 1;
    else
      v_skipped := v_skipped + 1;
    end if;
  end loop;
  select count(*)::integer into v_total from public.sequence_enrollments e
   where e.organization_id = p_org and e.sequence_id = p_sequence and e.status = 'active';
  if v_total > 10000 then
    raise exception 'at most 10,000 active enrollments' using errcode = 'P0001', hint = 'sequence:too_many_enrollments';
  end if;
  return jsonb_build_object('added', v_added, 'skipped', v_skipped, 'active', v_total);
end;
$$;
revoke all on function public.sequence_enroll(uuid, uuid, uuid[], uuid) from public, anon;
grant execute on function public.sequence_enroll(uuid, uuid, uuid[], uuid) to authenticated;

create or replace function public.sequence_unenroll(p_org uuid, p_enrollment uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_enr public.sequence_enrollments;
begin
  -- owner (991) ב: owners and admins; a manager only an enrollment of a record the manager reads (the enroll's rule)
  if p_org is null or p_enrollment is null or not coalesce(app.campaigns_writable(p_org) or app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_enr from public.sequence_enrollments e where e.organization_id = p_org and e.id = p_enrollment for update;
  if v_enr.id is null then
    raise exception 'enrollment not found' using errcode = 'P0001', hint = 'sequence:not_found';
  end if;
  if not app.is_admin(p_org) and not (
       (v_enr.lead_id is not null and exists (
          select 1 from public.leads l
           where l.organization_id = p_org and l.id = v_enr.lead_id
             and app.can_read_record(p_org, l.owner_id, l.team_id)
             and app.my_record_scope_ok(p_org, 'lead', 'view', l.owner_id, l.team_id, l.created_by, null)))
       or (v_enr.contact_id is not null and exists (
          select 1 from public.contacts c
           where c.organization_id = p_org and c.id = v_enr.contact_id
             and app.can_read_record(p_org, c.owner_id, c.team_id)
             and app.my_record_scope_ok(p_org, 'contact', 'view', c.owner_id, c.team_id, c.created_by, null)))) then
    raise exception 'enrollment not found' using errcode = 'P0001', hint = 'sequence:not_found';
  end if;
  if v_enr.status <> 'active' then
    return jsonb_build_object('stopped', false);
  end if;
  perform app.sequence_stop(v_enr, 'manual');
  return jsonb_build_object('stopped', true);
end;
$$;
revoke all on function public.sequence_unenroll(uuid, uuid) from public, anon;
grant execute on function public.sequence_unenroll(uuid, uuid) to authenticated;
