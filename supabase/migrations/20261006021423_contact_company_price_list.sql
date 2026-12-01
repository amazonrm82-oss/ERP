-- =============================================================================
-- Owner (593) ב: a contact's link to a company with a price list is set by those who set price lists
-- =============================================================================
-- When a company has a price list (companies.price_list_id not null), only owners, admins and catalog editors
-- (app.is_admin or app.can_edit_catalog: the right of app.customer_price_list_rights, 021422) change a contact's link
-- to it: adding a contact to it, moving one away from it, and clearing the link. Companies without a list stay as
-- before. A person's write only (current_user = 'authenticated'); server writes pass. Hint contact:company_price_list.
--
-- Every path that changes contacts.company_id:
--   * the forms, table cells, bulk changes and the API: trigger contacts_zz_company_price_list (invoker), on insert and
--     on an update of company_id, when the old or the new company has a list (read by app.company_has_price_list,
--     definer: a company the person cannot read is judged too, so a hidden listed company is not a way around it);
--   * CON-05 "make primary" is an update of contacts.company_id (contact_companies_primary), so the trigger judges it;
--     further (non-primary) links in contact_companies do not price anything and are not judged;
--   * a contacts import with a company column writes with the person's session: the row is refused with the hint and
--     the import reports it per row (isValidationRefusal takes this hint as a row refusal, not a plan limit);
--   * CON-09 (app.contacts_company_by_domain, redefined from 020465's body): when the single matched company has a list
--     and the person may not link to it, nothing is linked and the insert goes on;
--   * merges: app.merge_pick_check (021422's body) refuses a pick that changes the contact's company to or from a listed
--     one for a person without the right (merge_records runs as definer, so the column trigger never sees the pick);
--   * conversion: public.convert_lead (definer) links the new contact to an existing company of the lead's company name;
--     trigger leads_zz_convert_company_price_list refuses the conversion (its own hint lead:convert_company_price_list,
--     until the owner answers question 594) when that company has a list and the converting person lacks the right (only
--     a contact made in this transaction is judged, so a merge that carries an older conversion is not);
--   * a company merge moves the duplicate's contacts as the server (app.merge_move_links): public.merge_records (020560's
--     body) refuses it with the hint when either company has a list, the duplicate has any contact (in the bin too) and
--     the person lacks the right;
--   * purges (the companies FK set-null), sample data and other server paths are not judged.
--   * automations: set_field never writes company_id (closed field list); other server paths are not judged.

-- whether a company has a price list (definer: the rule judges hidden companies too; answers only true/false)
create or replace function app.company_has_price_list(p_org uuid, p_company uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_company is not null
     and exists (select 1 from public.companies co
                  where co.organization_id = p_org and co.id = p_company and co.price_list_id is not null)
$$;
revoke all on function app.company_has_price_list(uuid, uuid) from public, anon;
grant execute on function app.company_has_price_list(uuid, uuid) to authenticated;

create or replace function app.contact_company_price_list_rights() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' or not app.is_member(new.organization_id) then
    return new;
  end if;
  if tg_op = 'INSERT' and new.company_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.company_id is not distinct from old.company_id then
    return new;
  end if;
  if (app.company_has_price_list(new.organization_id, new.company_id)
      or (tg_op = 'UPDATE' and app.company_has_price_list(new.organization_id, old.company_id)))
     and not (app.is_admin(new.organization_id) or app.can_edit_catalog(new.organization_id)) then
    raise exception 'only owners, admins and catalog editors change a contact''s link to a company with a price list'
      using errcode = 'P0001', hint = 'contact:company_price_list';
  end if;
  return new;
end;
$$;
revoke all on function app.contact_company_price_list_rights() from public, anon;
grant execute on function app.contact_company_price_list_rights() to authenticated;
-- named to fire after contacts_company_by_domain (CON-09), so its own link is judged too
create or replace trigger contacts_zz_company_price_list before insert or update of company_id on public.contacts
  for each row execute function app.contact_company_price_list_rights();

-- conversion: the contact convert_lead made in this transaction, linked to a listed company by a person without the right
create or replace function app.convert_company_price_list() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or new.converted_contact_id is null then
    return null;
  end if;
  if exists (select 1 from public.contacts c
              where c.organization_id = new.organization_id and c.id = new.converted_contact_id
                and c.created_at = now()
                and app.company_has_price_list(c.organization_id, c.company_id))
     and not (app.is_admin(new.organization_id) or app.can_edit_catalog(new.organization_id)) then
    raise exception 'only owners, admins and catalog editors link a contact to a company with a price list'
      using errcode = 'P0001', hint = 'lead:convert_company_price_list';
  end if;
  return null;
end;
$$;
revoke all on function app.convert_company_price_list() from public, anon, authenticated, service_role;
create or replace trigger leads_zz_convert_company_price_list after update of converted_at on public.leads
  for each row
  when (old.converted_at is null and new.converted_at is not null)
  execute function app.convert_company_price_list();

-- CON-09 (020465's body): the single matched company is skipped when it has a list the person may not link to
create or replace function app.contacts_company_by_domain() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_rows record;
  v_count integer := 0;
  v_pick record;
begin
  if tg_op = 'UPDATE' then
    if new.company_id is distinct from old.company_id then
      new.company_matched_domain := null;
      new.company_match_kind := null;
    end if;
    return new;
  end if;

  new.company_matched_domain := null;
  new.company_match_kind := null;
  if new.company_id is not null or new.deleted_at is not null or nullif(btrim(new.email), '') is null then
    return new;
  end if;
  -- a person's write only: conversion, merges and sample data keep their own logic
  if current_user <> 'authenticated' then
    return new;
  end if;
  -- LEAD-08: a business that switched companies off gets no company by the email domain
  if exists (select 1 from public.org_modules m where m.organization_id = new.organization_id and not m.companies_enabled) then
    return new;
  end if;
  -- an import that mapped a company column decides the company itself
  if new.import_job_id is not null and exists (
    select 1 from public.import_jobs j
     where j.organization_id = new.organization_id and j.id = new.import_job_id and j.maps_company
  ) then
    return new;
  end if;

  for v_rows in select x.id, x.domain, x.kind from public.company_domain_matches(new.organization_id, new.email) x limit 2 loop
    v_count := v_count + 1;
    v_pick := v_rows;
  end loop;
  -- owner (593) ב: the one match is skipped (nothing is linked) when that company has a price list and the person may
  -- not link contacts to it; the insert itself goes on (021423)
  -- (nested: v_pick is assigned only when a match was read)
  if v_count = 1 then
    if app.company_has_price_list(new.organization_id, v_pick.id)
       and not (app.is_admin(new.organization_id) or app.can_edit_catalog(new.organization_id)) then
      return new;
    end if;
  end if;
  if v_count = 1 then
    new.company_id := v_pick.id;
    new.company_matched_domain := v_pick.domain;
    new.company_match_kind := v_pick.kind;
  end if;
  return new;
end;
$$;
revoke all on function app.contacts_company_by_domain() from public, anon;
grant execute on function app.contacts_company_by_domain() to authenticated, service_role;

-- merges (021422's body): a pick of the contact's company to or from a listed company needs the right
create or replace function app.merge_pick_check(p_org uuid, p_type text, p_keep jsonb, p_merge jsonb, p_cols text[])
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_value   uuid;
  v_tax     text;
  v_country text;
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
end;
$$;
revoke all on function app.merge_pick_check(uuid, text, jsonb, jsonb, text[]) from public, anon, authenticated, service_role;

-- a company merge that moves contacts to or from a listed company (020560's body plus the marked lines)
create or replace function public.merge_records(p_org uuid, p_type text, p_keep uuid, p_merge uuid, p_picks jsonb default '{}'::jsonb)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_table   text;
  v_keep    jsonb;
  v_merge   jsonb;
  v_allowed text[] := app.merge_columns(p_type);
  v_col     text;
  v_cols    text[];
  v_name    text;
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
     or not app.can_delete_record(p_org, (v_merge ->> 'owner_id')::uuid, (v_merge ->> 'team_id')::uuid) then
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
$$;

revoke all on function app.merge_columns(text) from public, anon;
grant execute on function app.merge_columns(text) to authenticated;
revoke all on function app.merge_move_links(uuid, text, uuid, uuid) from public, anon, authenticated;
revoke all on function public.merge_records(uuid, text, uuid, uuid, jsonb) from public, anon;
grant execute on function public.merge_records(uuid, text, uuid, uuid, jsonb) to authenticated;
