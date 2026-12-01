-- =============================================================================
-- Owner (594) ג, (595) ב: conversions link freely; a lead's company and a contact's further company with a price list
-- =============================================================================
-- (594) ג: converting a lead into a contact of a company with a price list passes WITH the link
-- (app.convert_company_price_list is now a no-op; its trigger stays; the hint lead:convert_company_price_list is retired).
-- 593's rule now covers the company named on a LEAD (leads.company_name, matched to a company the way public.convert_lead
-- does: the oldest live company whose lower(name) equals lower(btrim(company_name)), app.company_name_match): when that
-- company has a price list, only owners, admins and catalog editors (app.is_admin or app.can_edit_catalog) set or change
-- it on the lead. A person's write only (current_user = 'authenticated'), the outsider guard first; trigger
-- leads_zz_company_price_list (insert with a non-empty name, or an update whose folded name changes, when the new or the
-- old name matches a listed company), hint lead:company_price_list. Exempt and LOGGED: the public form and booking (no
-- session, so not judged) and an import (a row of the caller's own running import: import_job_id on insert, proven by
-- app.guard_import_tag; an update-mode import's update through app.import_write_running). The log is one audit_log entry
-- of the lead, action 'company_price_list', changes {source: 'form'|'import', company_id}, written by the definer AFTER
-- trigger leads_zz_company_price_list_log; a privacy erasure reaches it like every audit entry of the lead
-- (app.audit_erase_core erases the entries by entity_type 'leads' and entity_id). A lead merge pick of company_name to or
-- from a listed company's name needs the right (app.merge_pick_check, 021423's body).
-- (595) ב: a person's insert, removal, or change of company_id of a public.contact_companies row (a further company of a
-- contact) for a company with a price list needs the same right (trigger contact_companies_zz_price_list, invoker, judged
-- only for current_user = 'authenticated' at pg_trigger_depth() = 1: the server's primary-row upkeep
-- (contacts_company_links, definer) and merges pass), hint contact:company_price_list. A person's primary-link removal is
-- already refused by contact_company:primary; a primary row a person inserts is judged like any other.

-- (594) ג: the conversion passes with the link
create or replace function app.convert_company_price_list() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  return null;
end;
$$;
revoke all on function app.convert_company_price_list() from public, anon, authenticated, service_role;

-- the company a lead's company name names, the way public.convert_lead finds it (the oldest live company of that name)
create or replace function app.company_name_match(p_org uuid, p_name text) returns uuid
language sql stable security definer
set search_path = ''
as $$
  select c.id
    from public.companies c
   where coalesce(btrim(p_name), '') <> ''
     and c.organization_id = p_org
     and lower(c.name) = lower(btrim(p_name))
     and c.deleted_at is null
   order by c.created_at
   limit 1
$$;
revoke all on function app.company_name_match(uuid, text) from public, anon, authenticated, service_role;

-- whether that company has a price list (true/false only; for the invoker triggers)
create or replace function app.company_name_has_price_list(p_org uuid, p_name text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.company_has_price_list(p_org, app.company_name_match(p_org, p_name))
$$;
revoke all on function app.company_name_has_price_list(uuid, text) from public, anon;
grant execute on function app.company_name_has_price_list(uuid, text) to authenticated;

-- whether the caller's own running update-mode lead import is writing now (app.import_write_running, which is not
-- granted to clients; definer wrapper for the invoker trigger below)
create or replace function app.lead_import_update_running(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(app.import_write_running(p_org, 'lead'), false)
$$;
revoke all on function app.lead_import_update_running(uuid) from public, anon;
grant execute on function app.lead_import_update_running(uuid) to authenticated;

-- a lead's company: a person's write without the right is refused, an import's row passes (and is logged after)
create or replace function app.lead_company_price_list_rights() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' or not app.is_member(new.organization_id) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if coalesce(btrim(new.company_name), '') = '' then
      return new;
    end if;
  elsif lower(btrim(coalesce(new.company_name, ''))) is not distinct from lower(btrim(coalesce(old.company_name, ''))) then
    return new;
  end if;
  if not (app.company_name_has_price_list(new.organization_id, new.company_name)
          or (tg_op = 'UPDATE' and app.company_name_has_price_list(new.organization_id, old.company_name))) then
    return new;
  end if;
  if app.is_admin(new.organization_id) or app.can_edit_catalog(new.organization_id) then
    return new;
  end if;
  -- a row of the caller's own running import (insert: app.guard_import_tag proves import_job_id; update-mode: the header)
  if tg_op = 'INSERT' then
    if new.import_job_id is not null then
      return new;
    end if;
  elsif app.lead_import_update_running(new.organization_id) then
    return new;
  end if;
  raise exception 'only owners, admins and catalog editors set a lead''s company that has a price list'
    using errcode = 'P0001', hint = 'lead:company_price_list';
end;
$$;
revoke all on function app.lead_company_price_list_rights() from public, anon;
grant execute on function app.lead_company_price_list_rights() to authenticated;
create or replace trigger leads_zz_company_price_list before insert or update of company_name on public.leads
  for each row execute function app.lead_company_price_list_rights();

-- the log of the exempt paths: the public form or booking (no session) and imports
create or replace function app.lead_company_price_list_log() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_company uuid;
  v_source text;
begin
  if tg_op = 'UPDATE'
     and lower(btrim(coalesce(new.company_name, ''))) is not distinct from lower(btrim(coalesce(old.company_name, ''))) then
    return null;
  end if;
  v_company := app.company_name_match(new.organization_id, new.company_name);
  if v_company is null or not app.company_has_price_list(new.organization_id, v_company) then
    return null;
  end if;
  if tg_op = 'INSERT' then
    if auth.uid() is null then
      v_source := 'form';
    elsif new.import_job_id is not null then
      v_source := 'import';
    else
      return null;
    end if;
  elsif app.import_write_running(new.organization_id, 'lead') then
    v_source := 'import';
  else
    return null;
  end if;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (new.organization_id, auth.uid(), 'company_price_list', 'leads', new.id,
          jsonb_build_object('source', v_source, 'company_id', v_company));
  return null;
end;
$$;
revoke all on function app.lead_company_price_list_log() from public, anon, authenticated, service_role;
create or replace trigger leads_zz_company_price_list_log after insert or update of company_name on public.leads
  for each row execute function app.lead_company_price_list_log();

-- (595) ב: a further company of a contact
create or replace function app.contact_companies_price_list_rights() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_row public.contact_companies;
begin
  v_row := case when tg_op = 'DELETE' then old else new end;
  if current_user <> 'authenticated' or pg_trigger_depth() <> 1 or not app.is_member(v_row.organization_id) then
    return v_row;
  end if;
  if tg_op = 'UPDATE' and new.company_id is not distinct from old.company_id then
    return new;
  end if;
  if (app.company_has_price_list(v_row.organization_id, v_row.company_id)
      or (tg_op = 'UPDATE' and app.company_has_price_list(v_row.organization_id, old.company_id)))
     and not (app.is_admin(v_row.organization_id) or app.can_edit_catalog(v_row.organization_id)) then
    raise exception 'only owners, admins and catalog editors link a contact to a company with a price list'
      using errcode = 'P0001', hint = 'contact:company_price_list';
  end if;
  return v_row;
end;
$$;
revoke all on function app.contact_companies_price_list_rights() from public, anon;
grant execute on function app.contact_companies_price_list_rights() to authenticated;
create or replace trigger contact_companies_zz_price_list before insert or delete or update of company_id
  on public.contact_companies for each row execute function app.contact_companies_price_list_rights();

-- merges (021423's body): a lead's company name pick to or from a listed company needs the right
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
end;
$$;
revoke all on function app.merge_pick_check(uuid, text, jsonb, jsonb, text[]) from public, anon, authenticated, service_role;
