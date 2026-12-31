-- =============================================================================
-- CAP-02 / ADS-01 (owner 1116 א, before wave 6): a lead's whole campaign attribution is ONE merge pick
-- =============================================================================
-- Until now the merge screen offered a lead's `campaign` text alone; the rest of what the intake recorded about the visit
-- (leads.utm with its five classic keys and `extra`, referrer_url, landing_url, gclid, fbclid, ctwa_clid; migrations 0051,
-- 0092, 0098, 009810, 0115) always stayed the kept lead's, and a pick of the campaign text could mix two visits.
--
-- * The block: campaign, utm, referrer_url, landing_url, gclid, fbclid, ctwa_clid. app.merge_columns('lead') names every
--   column of it; the merge screen offers it as one row ("מקור ההגעה", src/features/merge/fields.ts: `campaign` is the
--   offered key and the other six travel with it, MERGE_COMPANIONS; test 61 compares them).
-- * public.merge_records takes the block as a whole: a pick of ANY of its columns picks all of them (so an older screen
--   that still sends `campaign` alone, during a deploy, moves the whole visit, never a mix). The lead's source (source_id)
--   stays its own pick, as before: it is a managed list a person also sets by hand, and contacts share the pick.
--   meta_lead_id / google_lead_id / tiktok_lead_id are not part of it: they are the lead's identity at the ad platform,
--   unique per business. Owner 1127 ב: on a lead merge the kept lead takes each of them that it lacks from the duplicate
--   (server only, not a pick, never over a non-empty one; the duplicate's is cleared first so the unique index never
--   clashes), so a lead the platform sends again is found on the kept lead. Contacts carry none of them.
-- * Owner 1126 ב: a contact's campaign block (its server-kept campaign and utm, SEG-02; contacts carry no referrer,
--   landing page or click ids) is one pick the same way (contact:first_source_locked).
-- * SEG-02 / DQL-04: the first source (source_id, campaign, utm; app.first_source_empty) is locked once set. merge_records
--   writes the picks as the server, so app.first_source_lock (which judges only an `authenticated` write) does not run;
--   app.merge_pick_check (021587's body plus the marked block) refuses a non-admin's pick of the block when the kept lead's
--   first source is set and the duplicate's block differs in any of its columns, or when the duplicate's block is empty
--   and the kept lead's is not, so a non-admin's pick never wipes server-written click ids, referrer or landing page
--   (hint lead:first_source_locked). Picking an identical block changes nothing and passes; a kept lead with an empty
--   first source takes the duplicate's block. The merge screen shows the row read-only for such a non-admin.
-- * Last source (server-only last_source_id, last_campaign, last_utm, last_source_at; SEG-02) is not a pick: after the
--   picks, the kept record takes the duplicate's last source when the duplicate's is newer (last_source_at later, or the
--   kept record has none), for leads and contacts alike (both carry the columns), as the server, all four together.
-- * public.merge_records is 021639's body plus the two marked blocks; app.merge_columns is 021942's body with the six
--   columns added. Grants unchanged (app.merge_columns: authenticated may execute; app.merge_pick_check: nobody;
--   public.merge_records: authenticated). No statement starts with drop; no row is removed. Safe to run twice.
-- =============================================================================

create or replace function app.merge_columns(p_type text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_type
    when 'lead' then array['full_name', 'email', 'phone', 'company_name', 'job_title', 'status_id', 'disqualify_reason',
                           'source_id', 'campaign', 'message', 'budget_agorot', 'owner_id',
                           'preferred_locale', 'preferred_channel', 'preferred_channel_source', 'requested_product_id',
                           'branch_id', 'gender',
                           'utm', 'referrer_url', 'landing_url', 'gclid', 'fbclid', 'ctwa_clid']
    when 'contact' then array['first_name', 'last_name', 'email', 'email_type', 'phone', 'phone_type', 'job_title', 'company_id',
                              'source_id', 'address_line', 'city', 'birth_date', 'owner_id', 'type_id',
                              'preferred_locale', 'preferred_channel', 'preferred_channel_source',
                              'billing_name', 'billing_tax_id', 'billing_address', 'shipping_address', 'billing_email',
                              'payment_terms', 'payment_days', 'price_list_id', 'gender',
                              'campaign', 'utm']
    when 'company' then array['name', 'tax_id', 'country', 'industry', 'website', 'email', 'phone', 'address_line', 'city',
                              'owner_id', 'type_id', 'billing_name', 'billing_address', 'shipping_address', 'billing_email',
                              'payment_terms', 'payment_days', 'price_list_id']
  end;
$$;
revoke all on function app.merge_columns(text) from public, anon;
grant execute on function app.merge_columns(text) to authenticated;

create or replace function app.merge_pick_check(p_org uuid, p_type text, p_keep jsonb, p_merge jsonb, p_cols text[])
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_value   uuid;
  v_tax     text;
  v_country text;
  v_keep_block  jsonb;
  v_merge_block jsonb;
  v_block   text[] := case p_type when 'lead' then array['campaign', 'utm', 'referrer_url', 'landing_url', 'gclid', 'fbclid', 'ctwa_clid']
                              when 'contact' then array['campaign', 'utm'] else '{}'::text[] end;
begin
  if 'preferred_channel_source' = any (p_cols) and not 'preferred_channel' = any (p_cols) then
    raise exception 'field preferred_channel_source is merged only with preferred_channel' using errcode = '22023';
  end if;

  -- SEG-02 / DQL-04 (owner, 26 October 2026, answer 1 (א)): a merge pick never changes a locked first source for anyone
  -- but owners and admins. The kept record's first source is locked once any part of it is set (app.first_source_empty);
  -- picking the duplicate's source (leads and contacts) or campaign (leads) then needs app.is_admin. A pick of the same
  -- value changes nothing and passes.
  if p_type in ('lead', 'contact')
     and not app.first_source_empty((p_keep ->> 'source_id')::uuid, p_keep ->> 'campaign', p_keep -> 'utm')
     and not app.is_admin(p_org)
     and (('source_id' = any (p_cols) and (p_merge ->> 'source_id') is distinct from (p_keep ->> 'source_id'))
          or ('campaign' = any (p_cols)
              and nullif(btrim(p_merge ->> 'campaign'), '') is distinct from nullif(btrim(p_keep ->> 'campaign'), ''))) then
    if p_type = 'contact' then
      raise exception 'the first source of a contact is locked' using errcode = 'P0001', hint = 'contact:first_source_locked';
    end if;
    raise exception 'the first source of a lead is locked' using errcode = 'P0001', hint = 'lead:first_source_locked';
  end if;

  -- CAP-02 / ADS-01 (021997): the lead's (and, owner 1126 ב, the contact's: campaign and utm) campaign block moves as a whole (merge_records adds the rest of it to any pick of
  -- one of its columns). Each side is compared as one normalized object: texts trimmed and empty = null, utm not an
  -- object = {}, an empty or null utm.extra dropped (= campaignBlockKey() in src/features/merge/campaign-block.ts). A
  -- non-admin may not pick a block that differs while the kept lead's first source is set, nor an empty block over a
  -- kept block that is not empty (a pick never wipes the server-written click ids, referrer or landing page).
  if p_type in ('lead', 'contact') and p_cols && v_block and not app.is_admin(p_org) then
    select jsonb_build_object(
             'campaign', nullif(btrim(b ->> 'campaign'), ''),
             'utm', case when jsonb_typeof(b -> 'utm') <> 'object' or b -> 'utm' is null then '{}'::jsonb
                         when coalesce(b -> 'utm' -> 'extra', '{}'::jsonb) in ('{}'::jsonb, 'null'::jsonb) then (b -> 'utm') - 'extra'
                         else b -> 'utm' end,
             'referrer_url', nullif(btrim(b ->> 'referrer_url'), ''),
             'landing_url', nullif(btrim(b ->> 'landing_url'), ''),
             'gclid', nullif(btrim(b ->> 'gclid'), ''),
             'fbclid', nullif(btrim(b ->> 'fbclid'), ''),
             'ctwa_clid', nullif(btrim(b ->> 'ctwa_clid'), ''))
      into v_keep_block from (select p_keep as b) x;
    select jsonb_build_object(
             'campaign', nullif(btrim(b ->> 'campaign'), ''),
             'utm', case when jsonb_typeof(b -> 'utm') <> 'object' or b -> 'utm' is null then '{}'::jsonb
                         when coalesce(b -> 'utm' -> 'extra', '{}'::jsonb) in ('{}'::jsonb, 'null'::jsonb) then (b -> 'utm') - 'extra'
                         else b -> 'utm' end,
             'referrer_url', nullif(btrim(b ->> 'referrer_url'), ''),
             'landing_url', nullif(btrim(b ->> 'landing_url'), ''),
             'gclid', nullif(btrim(b ->> 'gclid'), ''),
             'fbclid', nullif(btrim(b ->> 'fbclid'), ''),
             'ctwa_clid', nullif(btrim(b ->> 'ctwa_clid'), ''))
      into v_merge_block from (select p_merge as b) x;
    if v_merge_block is distinct from v_keep_block
       and (not app.first_source_empty((p_keep ->> 'source_id')::uuid, p_keep ->> 'campaign', p_keep -> 'utm')
            or jsonb_strip_nulls(v_merge_block) = '{"utm": {}}'::jsonb) then
      if p_type = 'contact' then
        raise exception 'the first source of a contact is locked' using errcode = 'P0001', hint = 'contact:first_source_locked';
      end if;
      raise exception 'the first source of a lead is locked' using errcode = 'P0001', hint = 'lead:first_source_locked';
    end if;
  end if;

  if p_type = 'company' and ('tax_id' = any (p_cols) or 'country' = any (p_cols)) then
    v_tax := case when 'tax_id' = any (p_cols) then p_merge ->> 'tax_id' else p_keep ->> 'tax_id' end;
    v_country := case when 'country' = any (p_cols) then p_merge ->> 'country' else p_keep ->> 'country' end;
    if v_tax is not null
       and (v_tax is distinct from p_keep ->> 'tax_id' or v_country is distinct from p_keep ->> 'country') then
      if v_country is distinct from 'IL' then
        if btrim(v_tax, E' \t\r\n') !~ '^[A-Za-z0-9 ./-]{2,30}$' then
          raise exception 'invalid company number' using errcode = 'P0001', hint = 'tax_id:invalid_foreign';
        end if;
      elsif not app.valid_israeli_id(v_tax) then
        raise exception 'invalid company number' using errcode = 'P0001', hint = 'tax_id:invalid';
      end if;
    end if;
  end if;

  -- owner (575) ב: a merge pick of the duplicate's price list follows the right of a direct write
  -- (app.customer_price_list_rights): only owners, admins and catalog editors change a customer's list. A pick of the
  -- same value changes nothing and passes.
  if p_type in ('contact', 'company') and 'price_list_id' = any (p_cols)
     and (p_merge ->> 'price_list_id')::uuid is distinct from (p_keep ->> 'price_list_id')::uuid
     and not (app.is_admin(p_org) or app.can_edit_catalog(p_org)) then
    raise exception 'only owners, admins and catalog editors set a customer''s price list' using errcode = 'P0001',
      hint = 'customer_price_list:forbidden';
  end if;

  -- owner (594) ג: a pick of a lead's company name to or from a name of a company with a price list needs the right (021424)
  if p_type = 'lead' and 'company_name' = any (p_cols)
     and lower(btrim(coalesce(p_merge ->> 'company_name', ''))) is distinct from lower(btrim(coalesce(p_keep ->> 'company_name', '')))
     and (app.company_name_has_price_list(p_org, p_keep ->> 'company_name')
          or app.company_name_has_price_list(p_org, p_merge ->> 'company_name'))
     and not (app.is_admin(p_org) or app.can_edit_catalog(p_org)) then
    raise exception 'only owners, admins and catalog editors set a lead''s company that has a price list'
      using errcode = 'P0001', hint = 'lead:company_price_list';
  end if;

  -- owner (593) ב: a pick that changes a contact's company, when the kept or the picked company has a price list, needs
  -- the same right (021423)
  if p_type = 'contact' and 'company_id' = any (p_cols)
     and (p_merge ->> 'company_id')::uuid is distinct from (p_keep ->> 'company_id')::uuid
     and (app.company_has_price_list(p_org, (p_keep ->> 'company_id')::uuid)
          or app.company_has_price_list(p_org, (p_merge ->> 'company_id')::uuid))
     and not (app.is_admin(p_org) or app.can_edit_catalog(p_org)) then
    raise exception 'only owners, admins and catalog editors change a contact''s link to a company with a price list'
      using errcode = 'P0001', hint = 'contact:company_price_list';
  end if;

  if p_type in ('contact', 'company') and 'type_id' = any (p_cols) then
    v_value := (p_merge ->> 'type_id')::uuid;
    if v_value is not null and v_value is distinct from (p_keep ->> 'type_id')::uuid
       and not exists (select 1 from public.record_type_options r
                        where r.organization_id = p_org and r.id = v_value and r.object_type = p_type and r.is_active) then
      raise exception 'pick a type from the list' using errcode = 'P0001', hint = 'record_type:invalid';
    end if;
  end if;

  if p_type = 'lead' and 'requested_product_id' = any (p_cols) then
    v_value := (p_merge ->> 'requested_product_id')::uuid;
    if v_value is not null and v_value is distinct from (p_keep ->> 'requested_product_id')::uuid then
      if not exists (select 1 from public.products p
                      where p.organization_id = p_org and p.id = v_value and p.is_active and p.archived_at is null) then
        raise exception 'the requested product is not available' using errcode = 'P0001', hint = 'lead:requested_product';
      end if;
      if not app.org_has_feature(p_org, 'products') then
        raise exception 'products are not in this plan' using errcode = 'P0001', hint = 'feature:products';
      end if;
    end if;
  end if;

  -- RVW-154 (א): a lead's branch is judged by a person's rule (app.branch_pick_check): the plan key and an active branch of
  -- the business. An empty pick or the kept lead's own branch passes.
  if p_type = 'lead' and 'branch_id' = any (p_cols) then
    v_value := (p_merge ->> 'branch_id')::uuid;
    if v_value is not null and v_value is distinct from (p_keep ->> 'branch_id')::uuid then
      if not coalesce(app.org_has_feature(p_org, 'branches'), false) then
        raise exception 'branches are not in the plan' using errcode = 'P0001', hint = 'feature:branches';
      end if;
      if not exists (select 1 from public.branches b
                      where b.organization_id = p_org and b.id = v_value and b.is_active) then
        raise exception 'the branch is not in use' using errcode = 'P0001', hint = 'branch:inactive';
      end if;
    end if;
  end if;
end;
$$;
revoke all on function app.merge_pick_check(uuid, text, jsonb, jsonb, text[]) from public, anon, authenticated, service_role;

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

  -- owner 1127 ב (021997): the kept lead takes each of the duplicate's ad-platform lead ids it lacks (server only, never a
  -- pick, never over a non-empty one). The duplicate's is cleared first, so the per-business unique index never clashes.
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
