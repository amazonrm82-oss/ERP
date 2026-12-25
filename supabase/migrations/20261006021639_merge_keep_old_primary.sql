-- =============================================================================
-- Contact merge: the kept contact's old primary phone or email is kept (backlog 15, CON-01 follow-up)
-- =============================================================================
-- Until now, when a person merging two contacts picked the duplicate's primary phone or email, the kept contact's own
-- primary value was overwritten by the pick and lost: app.merge_contact_channels_move (0109) only looks at the kept row
-- as it is after the picks, so the old value was neither on the row nor among its further phones and emails.
--
-- * app.merge_keep_old_primary(org, keep, old) (definer, no grants; called only by public.merge_records, which has
--   checked the rights first) is handed the kept row as it was BEFORE the picks (merge_records' v_keep). When the
--   primary phone (by phone_e164) or the primary email (trimmed, lower case) changed, the old value becomes a further
--   phone / email of the kept contact in public.contact_channels: the value as typed (an email lower-cased), its old
--   type as the label (phone_type / email_type, else 'other'), after the kept contact's last position (at most 1000).
--   The same shape rules as 0109's copy of the duplicate's primary ones apply (a phone with a normalized number, 1..254
--   characters; an email that looks like one, no spaces, at most 254). A value the kept contact already has as a further
--   one is skipped (contact_channels_once, on conflict do nothing). It is an insert only, so nothing here needs to be
--   pasted by hand.
-- * It runs right after the picks' update and before app.merge_move_links, so the duplicate's further phone or email
--   holding that same old value is then skipped by app.merge_contact_channels_move (the kept contact has it) and goes
--   with the duplicate: the value appears once.
-- * The new row is audited like any further phone or email (entity contacts, extra_phone / extra_email) through the
--   existing contact_channels audit trigger, with the merging person as actor.
-- * Leads have no further phones or emails (CON-01 is contacts only): a lead merge that picks the duplicate's phone or
--   email still replaces the kept lead's value, as before; the old value stays in the "merged" timeline entry's
--   snapshot and the audit history. Companies likewise are unchanged.
-- * public.merge_records is 021443's body (as 021443 wrote it) plus the marked lines.
-- Every statement is safe to run twice.

create or replace function app.merge_keep_old_primary(p_org uuid, p_keep uuid, p_old jsonb) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_keep public.contacts%rowtype;
  v_next integer;
begin
  select * into v_keep from public.contacts c where c.organization_id = p_org and c.id = p_keep;
  if v_keep.id is null or p_old is null then
    return;
  end if;

  select coalesce(max(ch.position), -1) + 1 into v_next
    from public.contact_channels ch where ch.organization_id = p_org and ch.contact_id = p_keep;

  insert into public.contact_channels (organization_id, contact_id, kind, label, value, position)
  select p_org, p_keep, x.kind, x.label, x.value, least(v_next + (row_number() over (order by x.ord))::integer - 1, 1000)
    from (
      select 0 as ord, 'phone' as kind,
             case when p_old ->> 'phone_type' in ('mobile', 'work', 'home', 'other') then p_old ->> 'phone_type' else 'other' end as label,
             btrim(p_old ->> 'phone') as value
       where p_old ->> 'phone_e164' is not null
         and char_length(btrim(p_old ->> 'phone')) between 1 and 254
         and (p_old ->> 'phone_e164') is distinct from v_keep.phone_e164
      union all
      select 1, 'email',
             case when p_old ->> 'email_type' in ('work', 'home', 'other') then p_old ->> 'email_type' else 'other' end,
             lower(btrim(p_old ->> 'email'))
       where lower(btrim(p_old ->> 'email')) like '_%@_%._%' and btrim(p_old ->> 'email') !~ '[[:space:]]'
         and char_length(btrim(p_old ->> 'email')) <= 254
         and lower(btrim(p_old ->> 'email')) is distinct from lower(btrim(v_keep.email))
    ) x
  on conflict do nothing;
end;
$$;
revoke all on function app.merge_keep_old_primary(uuid, uuid, jsonb) from public, anon, authenticated;

-- merges (021443's body plus the marked lines): the old primary phone or email of the kept contact is kept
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

  -- backlog 15 (021644): a contact's old primary phone or email that a pick replaced becomes a further one
  if p_type = 'contact' and cardinality(v_cols) > 0 then
    perform app.merge_keep_old_primary(p_org, p_keep, v_keep);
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
