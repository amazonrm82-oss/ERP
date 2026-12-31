-- =============================================================================
-- CAP-02 / ADS-01 follow-up (review of 021997): the ad-platform lead ids move BEFORE the picks are written
-- =============================================================================
-- 021997 moved the duplicate's meta_lead_id / google_lead_id / tiktok_lead_id to the kept lead (where it had none) AFTER
-- the update that writes the picks. A pick of the duplicate's status (status_id) fires leads_ad_events_update
-- (app.ad_events_lead, ADS-02) inside that update, while the kept lead did not hold the duplicate's Meta lead id yet:
-- the mapped status's Meta conversion event was never queued, and a merge that picked the status gave a different
-- outcome from one that took the same status otherwise. Now the ids move first, so every trigger of the picks' update
-- sees the kept lead's final ids, whatever is picked. (gclid is part of the campaign block, a pick, and moves in the
-- same update as the status, so the Google side was already consistent.)
-- Review of this file: with the ids in place first, a picked status the duplicate had already reported would be queued
-- again for the same Meta lead id (app.ad_events_once is per record, and the duplicate's row cascades away). So the
-- duplicate's events whose identifier the kept lead holds after the merge move to the kept lead first (skipping one the
-- kept lead already has for the same platform, kind and target); the picks' trigger then meets them and does nothing.
-- This is the smaller change: app.ad_event_queue and the worker's claim (pinned by test 489) stay as they are.
-- Only queued and sent events move; a refused or failed event of the duplicate still goes with it, so it never holds
-- the kept lead's once-row against a later event (for example after a marketing grant is recorded). The kept lead's row
-- is locked FOR UPDATE before the move (merge_records held no lock on it until the picks' update).
--
-- public.merge_records is 021997's body with the one marked block moved up, unchanged otherwise. Grants unchanged
-- (authenticated). No statement starts with drop; no row is removed. Safe to run twice.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.merge_records(p_org uuid, p_type text, p_keep uuid, p_merge uuid, p_picks jsonb DEFAULT '{}'::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_table   text;
  v_keep    jsonb;
  v_merge   jsonb;
  v_allowed text[] := app.merge_columns(p_type);
  v_col     text;
  v_cols    text[];
  v_name    text;
  v_new_name text;
begin
  if v_allowed is null then
    raise exception 'unknown record type' using errcode = '22023';
  end if;
  if p_keep = p_merge then
    raise exception 'a record cannot be merged with itself' using errcode = '22023';
  end if;
  v_table := case p_type when 'lead' then 'leads' when 'contact' then 'contacts' else 'companies' end;
  execute format('select to_jsonb(t) from public.%I t where organization_id = $1 and id = $2 and deleted_at is null', v_table)
    into v_keep using p_org, p_keep;
  execute format('select to_jsonb(t) from public.%I t where organization_id = $1 and id = $2 and deleted_at is null', v_table)
    into v_merge using p_org, p_merge;
  if v_keep is null or v_merge is null
     or not app.org_writable(p_org)
     or not app.can_edit_record(p_org, (v_keep ->> 'owner_id')::uuid, (v_keep ->> 'team_id')::uuid)
     or not app.can_delete_record(p_org, (v_merge ->> 'owner_id')::uuid, (v_merge ->> 'team_id')::uuid)
     -- PRM-03 (review M1): the kept record in the caller's edit scope, the duplicate in their delete scope
     or not app.my_record_edit_ok(p_org, p_type, (v_keep ->> 'owner_id')::uuid, (v_keep ->> 'team_id')::uuid,
                                  (v_keep ->> 'created_by')::uuid, null)
     or not app.role_scope_covers(p_org, p_type, 'delete', (v_merge ->> 'owner_id')::uuid, (v_merge ->> 'team_id')::uuid,
                                  (v_merge ->> 'created_by')::uuid) then
    raise exception 'not found or not permitted' using errcode = '42501';
  end if;
  if p_type = 'lead' and v_keep ->> 'converted_at' is not null and v_merge ->> 'converted_at' is not null then
    raise exception 'both leads were converted' using errcode = 'P0001', hint = 'merge:both_converted';
  end if;

  -- owner (593) ב (review of 021423): a company merge moves the duplicate's contacts to the kept company
  -- (app.merge_move_links, as the server); when either company has a price list and the duplicate has any contact (in
  -- the bin too), that move needs the right of a person's link (app.is_admin or app.can_edit_catalog)
  if p_type = 'company'
     and (app.company_has_price_list(p_org, p_keep) or app.company_has_price_list(p_org, p_merge))
     and exists (select 1 from public.contacts c where c.organization_id = p_org and c.company_id = p_merge)
     and not (app.is_admin(p_org) or app.can_edit_catalog(p_org)) then
    raise exception 'only owners, admins and catalog editors move contacts to or from a company with a price list'
      using errcode = 'P0001', hint = 'contact:company_price_list';
  end if;

  -- the fields picked from the duplicate (an owner comes with their team), judged by a person's rules and written in one
  -- update, so columns that are checked together (payment_terms + payment_days) are judged together (RVW-26)
  select coalesce(array_agg(key order by key), '{}') into v_cols
    from jsonb_each_text(coalesce(p_picks, '{}'::jsonb)) where value = 'merge';
  foreach v_col in array v_cols loop
    if not v_col = any (v_allowed) then
      raise exception 'field % cannot be merged', v_col using errcode = '22023';
    end if;
  end loop;
  -- CAP-02 / ADS-01 (021997): a lead's campaign block is one pick; any of its columns brings all of them
  if p_type = 'lead'
     and v_cols && array['campaign', 'utm', 'referrer_url', 'landing_url', 'gclid', 'fbclid', 'ctwa_clid'] then
    select array_agg(distinct c order by c) into v_cols
      from unnest(v_cols || array['campaign', 'utm', 'referrer_url', 'landing_url', 'gclid', 'fbclid', 'ctwa_clid']) u(c);
  end if;
  -- owner 1126 ב (021997): a contact's campaign block (campaign, utm) is one pick too
  if p_type = 'contact' and v_cols && array['campaign', 'utm'] then
    select array_agg(distinct c order by c) into v_cols from unnest(v_cols || array['campaign', 'utm']) u(c);
  end if;
  if cardinality(v_cols) > 0 then
    perform app.merge_pick_check(p_org, p_type, v_keep, v_merge, v_cols);
  end if;

  -- delta review of 021424 (after the picks' own rules, so a refused pick keeps its own hint): a company merge deletes the duplicate (app.merge_delete_duplicate) and may pick its name, as
  -- the server, so companies_zz_price_list_name does not judge it; the same rule is applied here to both companies: without
  -- the right, the duplicate must have no price list, a listed kept company keeps its folded name, and neither company's
  -- old name nor the kept company's new name may change which company app.company_name_match answers, to or from a
  -- company with a price list
  if p_type = 'company' and not (app.is_admin(p_org) or app.can_edit_catalog(p_org)) then
    v_new_name := case when coalesce(p_picks, '{}'::jsonb) ->> 'name' = 'merge' then v_merge ->> 'name' else v_keep ->> 'name' end;
    if v_merge ->> 'price_list_id' is not null
       or (v_keep ->> 'price_list_id' is not null
           and lower(v_new_name) is distinct from lower(v_keep ->> 'name'))
       or app.company_name_match_moves(p_org, array[v_keep ->> 'name', v_merge ->> 'name', v_new_name],
            jsonb_build_array(jsonb_build_object('id', p_merge, 'live', false),
                              jsonb_build_object('id', p_keep, 'name', v_new_name, 'live', true,
                                                 'created_at', v_keep -> 'created_at'))) then
      raise exception 'only owners, admins and catalog editors merge a company tied to a price list'
        using errcode = 'P0001', hint = 'company:price_list_name';
    end if;
  end if;

  -- owner 1127 ב (021997): the kept lead takes each of the duplicate's ad-platform lead ids it lacks (server only, never a
  -- pick, never over a non-empty one). The duplicate's is cleared first, so the per-business unique index never clashes.
  -- 022010: before the picks' update, so its triggers (a picked status's ad conversion event, ADS-02) see the final ids.
  if p_type = 'lead'
     and ((v_keep ->> 'meta_lead_id') is null and (v_merge ->> 'meta_lead_id') is not null
          or (v_keep ->> 'google_lead_id') is null and (v_merge ->> 'google_lead_id') is not null
          or (v_keep ->> 'tiktok_lead_id') is null and (v_merge ->> 'tiktok_lead_id') is not null) then
    update public.leads m
       set meta_lead_id = case when v_keep ->> 'meta_lead_id' is null then null else m.meta_lead_id end,
           google_lead_id = case when v_keep ->> 'google_lead_id' is null then null else m.google_lead_id end,
           tiktok_lead_id = case when v_keep ->> 'tiktok_lead_id' is null then null else m.tiktok_lead_id end
     where m.organization_id = p_org and m.id = p_merge;
    update public.leads k
       set meta_lead_id = coalesce(k.meta_lead_id, v_merge ->> 'meta_lead_id'),
           google_lead_id = coalesce(k.google_lead_id, v_merge ->> 'google_lead_id'),
           tiktok_lead_id = coalesce(k.tiktok_lead_id, v_merge ->> 'tiktok_lead_id')
     where k.organization_id = p_org and k.id = p_keep;
  end if;

  -- 022010 (review): the duplicate's ad conversion events follow its platform identifier to the kept lead, so a picked
  -- status the duplicate already reported is not queued again for the same Meta lead id or click id (app.ad_events_once is
  -- per record; the picks' trigger then meets the moved row and does nothing). Only an event whose identifier the kept
  -- lead holds after this merge moves (Meta: the id moved just above; Google: the click id, a pick of the campaign
  -- block), and only while queued or sent; one the kept lead already has for the same platform, kind and target stays and
  -- goes with the duplicate. A queued event's job names the event id only, and the worker's claim judges it again
  -- against the kept lead.
  if p_type = 'lead' then
    -- the kept lead's row first, so a status write racing the merge waits and then meets the moved rows
    perform 1 from public.leads l where l.organization_id = p_org and l.id = p_keep for update;
    update app.ad_events e
       set lead_id = p_keep
     where e.organization_id = p_org and e.lead_id = p_merge
       and e.state in ('queued', 'sent')
       and ((e.platform = 'meta' and (v_merge ->> 'meta_lead_id') is not null
             and coalesce(v_keep ->> 'meta_lead_id', v_merge ->> 'meta_lead_id') = (v_merge ->> 'meta_lead_id'))
            or (e.platform = 'google' and (v_merge ->> 'gclid') is not null
                and (case when 'gclid' = any (v_cols) then v_merge ->> 'gclid' else v_keep ->> 'gclid' end) = (v_merge ->> 'gclid')))
       and not exists (select 1 from app.ad_events k
                        where k.organization_id = e.organization_id and k.id <> e.id
                          and k.platform = e.platform and k.trigger_kind = e.trigger_kind
                          and coalesce(k.target_id, '00000000-0000-0000-0000-000000000000'::uuid)
                              = coalesce(e.target_id, '00000000-0000-0000-0000-000000000000'::uuid)
                          and coalesce(k.deal_id, k.lead_id) = coalesce(e.deal_id, p_keep));
  end if;

  if cardinality(v_cols) > 0 then
    if 'owner_id' = any (v_cols) then
      v_cols := v_cols || 'team_id'::text;
    end if;
    execute format('update public.%1$I k set (%2$s) = row(%3$s) from public.%1$I m where k.id = $1 and m.id = $2',
                   v_table,
                   (select string_agg(format('%I', c), ', ' order by n) from unnest(v_cols) with ordinality u(c, n)),
                   (select string_agg(format('m.%I', c), ', ' order by n) from unnest(v_cols) with ordinality u(c, n)))
      using p_keep, p_merge;
    -- a company number stored the way app.check_company_tax_id stores a person's (merge_pick_check judged the pair)
    if p_type = 'company' and ('tax_id' = any (v_cols) or 'country' = any (v_cols)) then
      update public.companies
         set tax_id = case when country = 'IL' then lpad(tax_id, 9, '0') else btrim(tax_id, E' \t\r\n') end
       where organization_id = p_org and id = p_keep and tax_id is not null
         and tax_id is distinct from (case when country = 'IL' then lpad(tax_id, 9, '0') else btrim(tax_id, E' \t\r\n') end);
    end if;
  end if;

  -- backlog 15 (021639): a contact's old primary phone or email that a pick replaced becomes a further one
  if p_type = 'contact' and cardinality(v_cols) > 0 then
    perform app.merge_keep_old_primary(p_org, p_keep, v_keep);
  end if;
  -- owner (885) ב (021639): a lead's old primary phone or email that a pick replaced is written on its timeline
  if p_type = 'lead' and cardinality(v_cols) > 0 then
    perform app.merge_lead_old_primary(p_org, p_keep, p_merge, v_keep);
  end if;

  -- SEG-02 (021997): the last source is not a pick; the kept record takes the duplicate's when the duplicate's is newer
  if p_type in ('lead', 'contact') and (v_merge ->> 'last_source_at') is not null
     and ((v_keep ->> 'last_source_at') is null
          or (v_merge ->> 'last_source_at')::timestamptz > (v_keep ->> 'last_source_at')::timestamptz) then
    execute format('update public.%1$I k set last_source_id = m.last_source_id, last_campaign = m.last_campaign,
                           last_utm = m.last_utm, last_source_at = m.last_source_at
                      from public.%1$I m where k.id = $1 and m.id = $2', v_table)
      using p_keep, p_merge;
  end if;

  -- tags joined; custom fields joined, the kept record's values winning
  execute format(
    'update public.%1$I k set tag_ids = array(select distinct unnest(k.tag_ids || m.tag_ids)),
                             custom_fields = m.custom_fields || k.custom_fields
       from public.%1$I m where k.id = $1 and m.id = $2', v_table)
    using p_keep, p_merge;

  -- a converted duplicate passes its conversion to the kept lead
  if p_type = 'lead' and v_merge ->> 'converted_at' is not null then
    update public.leads k
       set converted_at = m.converted_at, converted_contact_id = m.converted_contact_id,
           converted_company_id = m.converted_company_id, converted_deal_id = m.converted_deal_id, status_id = m.status_id
      from public.leads m where k.id = p_keep and m.id = p_merge;
  end if;

  perform app.merge_move_links(p_org, p_type, p_keep, p_merge);

  v_name := coalesce(nullif(v_merge ->> 'full_name', ''), nullif(v_merge ->> 'name', ''), v_merge ->> 'email', v_merge ->> 'phone', '');
  execute format(
    'insert into public.activities (organization_id, type, body, metadata, %I, created_by)
     values ($1, ''system'', $2, $3, $4, $5)', p_type || '_id')
    using p_org, 'מוזג עם רשומה כפולה: ' || v_name, jsonb_build_object('merged_id', p_merge, 'merged', v_merge), p_keep, auth.uid();

  perform app.merge_delete_duplicate(p_org, v_table, p_merge);
end;
$function$;

revoke all on function public.merge_records(uuid, text, uuid, uuid, jsonb) from public, anon;
grant execute on function public.merge_records(uuid, text, uuid, uuid, jsonb) to authenticated;
