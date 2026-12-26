-- =============================================================================
-- CMP-01: the delta review of lane/w5-i: a prepared list changed by anyone but its own fresh preparation is unprepared
-- =============================================================================
-- public.campaign_set_recipients (021696's body plus one block): a call on a prepared list by a person other than
-- recipients_prepared_by, or any call without p_first, clears recipients_prepared_at (and the count and the stored
-- estimate). public.campaign_approve then refuses ('campaign:not_prepared') until the list is prepared again, and a list
-- prepared again by someone else stays refused by 021701's 'campaign:list_changed'. Only the preparer's own run of calls
-- (p_first, then the rest, then p_last) leaves a prepared list behind.
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

create or replace function public.campaign_set_recipients(p_org uuid, p_campaign uuid, p_ids uuid[], p_first boolean,
                                                          p_last boolean)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_c public.campaigns;
  v_segment public.segments;
  v_added integer := 0;
  v_total integer;
begin
  if p_org is null or p_campaign is null or not app.campaigns_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'campaigns'), false) then
    raise exception 'campaigns are not in the plan' using errcode = 'P0001', hint = 'feature:campaigns';
  end if;
  if coalesce(cardinality(p_ids), 0) > 1000 then
    raise exception 'at most 1,000 at a time' using errcode = '22023', hint = 'campaign:too_many';
  end if;
  select * into v_c from public.campaigns c where c.organization_id = p_org and c.id = p_campaign for update;
  if v_c.id is null then
    raise exception 'campaign not found' using errcode = 'P0001', hint = 'campaign:not_found';
  end if;
  if v_c.status <> 'draft' then
    raise exception 'the campaign is not a draft' using errcode = 'P0001', hint = 'campaign:not_draft';
  end if;
  select * into v_segment from public.segments s where s.organization_id = p_org and s.id = v_c.segment_id;
  if v_segment.id is null then
    raise exception 'the campaign has no segment' using errcode = 'P0001', hint = 'campaign:no_segment';
  end if;

  -- the delta review: any change of a prepared list that is not its own preparer's fresh start (another person's call, or a
  -- call without p_first) unprepares it, so campaign_approve refuses until it is prepared and seen again
  if v_c.recipients_prepared_at is not null and (not coalesce(p_first, false) or v_c.recipients_prepared_by is distinct from auth.uid()) then
    update public.campaigns c set recipients_prepared_at = null, recipient_count = 0, estimate = null
     where c.id = p_campaign;
  end if;

  if p_first then
    update public.campaign_recipients r set status = 'removed', skip_reason = null
     where r.organization_id = p_org and r.campaign_id = p_campaign and r.status = 'pending';
    update public.campaigns c set recipients_prepared_at = null, recipient_count = 0, estimate = null
     where c.id = p_campaign;
  end if;

  -- each id judged again: a live record of the segment's type in this business that the caller reads, and for a static
  -- segment one of its members
  if v_segment.object_type = 'lead' then
    with picked as (
      select distinct l.id
        from unnest(coalesce(p_ids, '{}'::uuid[])) x(id)
        join public.leads l on l.organization_id = p_org and l.id = x.id and l.deleted_at is null
       where app.can_read_record(p_org, l.owner_id, l.team_id)
         and app.my_record_scope_ok(p_org, 'lead', 'view', l.owner_id, l.team_id, l.created_by, null)
         and (v_segment.kind = 'dynamic'
              or exists (select 1 from public.segment_members m
                          where m.organization_id = p_org and m.segment_id = v_segment.id and m.lead_id = l.id))
    ), ins as (
      insert into public.campaign_recipients (organization_id, campaign_id, lead_id)
      select p_org, p_campaign, p.id from picked p
      on conflict (campaign_id, lead_id) where lead_id is not null
        do update set status = 'pending', skip_reason = null
          where public.campaign_recipients.status in ('removed', 'pending')
      returning 1
    )
    select count(*)::integer into v_added from ins;
  else
    with picked as (
      select distinct c.id
        from unnest(coalesce(p_ids, '{}'::uuid[])) x(id)
        join public.contacts c on c.organization_id = p_org and c.id = x.id and c.deleted_at is null
       where app.can_read_record(p_org, c.owner_id, c.team_id)
         and app.my_record_scope_ok(p_org, 'contact', 'view', c.owner_id, c.team_id, c.created_by, null)
         and (v_segment.kind = 'dynamic'
              or exists (select 1 from public.segment_members m
                          where m.organization_id = p_org and m.segment_id = v_segment.id and m.contact_id = c.id))
    ), ins as (
      insert into public.campaign_recipients (organization_id, campaign_id, contact_id)
      select p_org, p_campaign, p.id from picked p
      on conflict (campaign_id, contact_id) where contact_id is not null
        do update set status = 'pending', skip_reason = null
          where public.campaign_recipients.status in ('removed', 'pending')
      returning 1
    )
    select count(*)::integer into v_added from ins;
  end if;

  select count(*)::integer into v_total from public.campaign_recipients r
   where r.organization_id = p_org and r.campaign_id = p_campaign and r.status = 'pending';
  if v_total > 10000 then
    raise exception 'at most 10,000 recipients' using errcode = 'P0001', hint = 'campaign:too_many_recipients';
  end if;
  if p_last then
    update public.campaigns c
       set recipients_prepared_at = now(), recipients_prepared_by = auth.uid(), recipient_count = v_total, estimate = null
     where c.id = p_campaign;
  end if;
  return jsonb_build_object('added', v_added, 'total', v_total);
end;
$$;
revoke all on function public.campaign_set_recipients(uuid, uuid, uuid[], boolean, boolean) from public, anon;
grant execute on function public.campaign_set_recipients(uuid, uuid, uuid[], boolean, boolean) to authenticated;
