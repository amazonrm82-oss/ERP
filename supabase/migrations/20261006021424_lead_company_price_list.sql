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
-- Review of 021424: a no-session UPDATE that changes the name to a listed company's is logged as 'form' too; a prefill
-- link (public.prefill_public_submit) skips such a company name unless its maker may set it (app.member_may_set_price_list);
-- a person cannot move which company a name matches: a company insert gets created_at = now(), and a rename, bin or
-- restore of a company with its own list, or one that changes which company its old or new folded name matches to or from
-- a listed company, needs the right (trigger companies_zz_price_list_name, hint company:price_list_name; exact since the
-- delta review: a newer twin is free); a company merge (public.merge_records, definer, which deletes the duplicate) is
-- judged by the same rule for both companies and the name pick.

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
   order by c.created_at, c.id
   limit 1
$$;
revoke all on function app.company_name_match(uuid, text) from public, anon, authenticated, service_role;

-- whether that company has a price list (true/false only; for the invoker triggers)
create or replace function app.company_name_has_price_list(p_org uuid, p_name text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.is_member(p_org) and app.company_has_price_list(p_org, app.company_name_match(p_org, p_name))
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
  elsif auth.uid() is null then
    -- a public path without a session that changes the name (a repeat inquiry, a prefill link): logged as the form
    v_source := 'form';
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

-- whether a member may set price lists now (the right of app.is_admin or app.can_edit_catalog, for a named user): an active
-- owner or admin, or an active manager or member holding the edit_catalog grant while the plan has granular_permissions
create or replace function app.member_may_set_price_list(p_org uuid, p_user uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_user is not null
     and exists (select 1 from public.memberships m
                  where m.organization_id = p_org and m.user_id = p_user and m.status = 'active'
                    and (m.role in ('owner', 'admin')
                         or (m.role in ('manager', 'member')
                             and coalesce(app.org_has_feature(p_org, 'granular_permissions'), false)
                             and exists (select 1 from public.member_permissions mp
                                          where mp.organization_id = p_org and mp.user_id = p_user
                                            and 'edit_catalog' = any (mp.permissions)))))
$$;
revoke all on function app.member_may_set_price_list(uuid, uuid) from public, anon, authenticated, service_role;

-- MEDIUM 2 (review of 021424), made exact by the delta review: which company a lead's name matches must not be moved by
-- a person without the right. A person's company insert always gets created_at = now() (no backdated "oldest" twin); a
-- person's rename, bin or restore is refused (hint company:price_list_name) when the company itself has a price list, or
-- when it changes which company app.company_name_match answers for its old or its new folded name, to or from a company
-- with a price list (created_at never changes on update: app.touch_row keeps it). A newer twin stays free.
-- app.company_name_match_as: the match of a name with some companies' state replaced (p_rows: [{id, name, live,
-- created_at}]); ties on created_at are broken by id here and in app.company_name_match, while public.convert_lead
-- (000500's body) keeps "order by created_at" alone: a tie of two live same-named companies created in one transaction is
-- judged by id here and is arbitrary in convert_lead (accepted, convert_lead is not redefined for it). Names fold as the
-- match does: the stored side lower(name) with no trim, the lead side lower(btrim(...)); a stored name with a trailing
-- space matches no lead, so renaming "Acme" to "Acme " is a change. Accepted (fails safe): undoing an import whose
-- company is the OLDEST of its name, while a listed company of that name was made later, moves the match and is refused
-- for a person without the right (hint company:price_list_name); an owner, admin or catalog editor undoes it.
create or replace function app.company_name_match_as(p_org uuid, p_name text, p_rows jsonb) returns uuid
language sql stable security definer
set search_path = ''
as $$
  select x.id
    from (select c.id, c.created_at
            from public.companies c
           where c.organization_id = p_org and c.deleted_at is null and lower(c.name) = lower(btrim(p_name))
             and not exists (select 1 from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) r
                              where (r ->> 'id')::uuid = c.id)
          union all
          select (r ->> 'id')::uuid, (r ->> 'created_at')::timestamptz
            from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) r
           where coalesce((r ->> 'live')::boolean, false) and lower(r ->> 'name') = lower(btrim(p_name))) x
   where coalesce(btrim(p_name), '') <> ''
   order by x.created_at, x.id
   limit 1
$$;
revoke all on function app.company_name_match_as(uuid, text, jsonb) from public, anon, authenticated, service_role;

-- whether replacing those companies' state changes the match of any of the names to or from a company with a price list
-- (true/false only; members only; for the invoker trigger below and the company merge)
create or replace function app.company_name_match_moves(p_org uuid, p_names text[], p_rows jsonb) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.is_member(p_org)
     and exists (select 1
                   from (select app.company_name_match_as(p_org, n, '[]'::jsonb) as before_id,
                                app.company_name_match_as(p_org, n, p_rows) as after_id
                           from unnest(p_names) n
                          where coalesce(btrim(n), '') <> '') m
                  where m.before_id is distinct from m.after_id
                    and (app.company_has_price_list(p_org, m.before_id) or app.company_has_price_list(p_org, m.after_id)))
$$;
revoke all on function app.company_name_match_moves(uuid, text[], jsonb) from public, anon;
grant execute on function app.company_name_match_moves(uuid, text[], jsonb) to authenticated;

create or replace function app.companies_price_list_name() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' or not app.is_member(new.organization_id) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
    return new;
  end if;
  -- the stored side's fold, exactly as the match reads it (lower(c.name), no trim): a trailing space is a change
  if lower(new.name) is not distinct from lower(old.name)
     and new.deleted_at is not distinct from old.deleted_at then
    return new;
  end if;
  if (old.price_list_id is not null or new.price_list_id is not null
      or app.company_name_match_moves(new.organization_id, array[old.name, new.name],
           jsonb_build_array(jsonb_build_object('id', new.id, 'name', new.name, 'live', new.deleted_at is null,
                                                'created_at', old.created_at))))
     and not (app.is_admin(new.organization_id) or app.can_edit_catalog(new.organization_id)) then
    raise exception 'only owners, admins and catalog editors rename a company tied to a price list'
      using errcode = 'P0001', hint = 'company:price_list_name';
  end if;
  return new;
end;
$$;
revoke all on function app.companies_price_list_name() from public, anon;
grant execute on function app.companies_price_list_name() to authenticated;
create or replace trigger companies_zz_price_list_name before insert or update of name, deleted_at
  on public.companies for each row execute function app.companies_price_list_name();

-- merges (021423's body plus the marked lines): a company merge judged by the company name rule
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

-- BIZ-05 (021362's body plus the marked lines): a prefill link writes a lead's company tied to a price list only for a
-- maker who may set it
create or replace function public.prefill_public_submit(p_token text, p_ip_hash text default null, p_values jsonb default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_take record;
  v_link app.prefill_links;
  v_form public.prefill_forms;
  v_type text;
  v_row jsonb;
  v_custom_now jsonb;
  v_fields jsonb;
  v_field jsonb;
  v_key text;
  v_value jsonb;
  v_text text;
  v_def public.field_definitions;
  v_set jsonb := '{}'::jsonb;
  v_custom jsonb := '{}'::jsonb;
  v_changed text[] := '{}';
  v_skipped text[] := '{}';
  v_count integer;
  v_norm text;
  v_date date;
  v_body text;
begin
  v_take := app.prefill_link_take(p_token, p_ip_hash);
  if v_take.verdict = 'rate' then
    return jsonb_build_object('rate_limited', true);
  end if;
  if v_take.verdict = 'done' then
    return jsonb_build_object('status', 'done');
  end if;
  -- one submission per link: the row lock orders two at once; the second sees it sent
  select * into v_link from app.prefill_links l where l.id = (v_take.link).id for update;
  if v_link.submitted_at is not null then
    return jsonb_build_object('status', 'done');
  end if;
  -- judged again on the locked row (turned off or closed between the lookup and the lock)
  if v_link.revoked_at is not null or not app.prefill_link_usable(v_link) then
    raise exception 'link not found' using errcode = 'P0002';
  end if;
  -- 10 submissions per link in 10 minutes (an invalid one counts too)
  update app.prefill_links l
     set submit_window_started_at = case when l.submit_window_started_at > now() - interval '10 minutes' then l.submit_window_started_at else now() end,
         submit_count = case when l.submit_window_started_at > now() - interval '10 minutes' then l.submit_count + 1 else 1 end
   where l.id = v_link.id
  returning l.submit_count into v_count;
  if v_count > 10 then
    return jsonb_build_object('rate_limited', true);
  end if;
  -- a wrong answer is answered, not raised, so the try above stays counted (an exception would roll it back)
  begin
  if p_values is null or jsonb_typeof(p_values) <> 'object' then
    raise exception 'the answers are not an object' using errcode = '22023';
  end if;

  select * into v_form from public.prefill_forms f where f.organization_id = v_link.organization_id and f.id = v_link.prefill_form_id;
  v_type := case when v_link.lead_id is not null then 'lead' else 'contact' end;
  -- the record, locked for the write
  if v_link.lead_id is not null then
    select to_jsonb(r) into v_row from public.leads r where r.organization_id = v_link.organization_id and r.id = v_link.lead_id for update;
  else
    select to_jsonb(r) into v_row from public.contacts r where r.organization_id = v_link.organization_id and r.id = v_link.contact_id for update;
  end if;
  v_custom_now := case when jsonb_typeof(v_row -> 'custom_fields') = 'object' then v_row -> 'custom_fields' else '{}'::jsonb end;
  v_fields := app.prefill_link_fields(v_link);

  -- only the fields the page shows; anything else is refused
  for v_key in select k from jsonb_object_keys(p_values) k loop
    if not exists (select 1 from jsonb_array_elements(v_fields) e where e ->> 'key' = v_key) then
      raise exception 'unknown field' using errcode = '22023';
    end if;
  end loop;

  for v_field in select e from jsonb_array_elements(v_fields) e loop
    v_key := v_field ->> 'key';
    v_value := p_values -> v_key;
    if v_value is not null and (jsonb_typeof(v_value) = 'null'
                                or (jsonb_typeof(v_value) = 'string' and btrim(v_value #>> '{}') = '')
                                or (jsonb_typeof(v_value) = 'array' and jsonb_array_length(v_value) = 0)) then
      v_value := null;
    end if;
    if v_key like 'cf:%' then
      select * into v_def from public.field_definitions d
       where d.organization_id = v_link.organization_id and d.object_type = v_type and d.key = substr(v_key, 4);
      if v_value is null then
        if v_def.is_required and coalesce(jsonb_typeof(v_field -> 'value'), 'null') = 'null' then
          raise exception 'required field missing: %', v_key using errcode = '22023';
        end if;
        continue;
      end if;
      if v_def.field_type in ('text', 'address') and jsonb_typeof(v_value) = 'string' then
        v_value := to_jsonb(btrim(v_value #>> '{}'));
        if char_length(v_value #>> '{}') > 500 then
          raise exception 'invalid custom field: %', v_def.key using errcode = '22023';
        end if;
      end if;
      if not app.custom_value_ok(v_def.field_type, v_def.options, v_value) then
        raise exception 'invalid custom field: %', v_def.key using errcode = '22023';
      end if;
      continue when (v_custom_now -> v_def.key) is not distinct from v_value;
      -- FLD-07: a read-only value that is filled stays; a unique value another live record holds stays
      if v_def.is_read_only and coalesce(jsonb_typeof(v_field -> 'value'), 'null') <> 'null' then
        v_skipped := v_skipped || v_def.label;
        continue;
      end if;
      if v_def.is_unique then
        v_norm := app.custom_unique_norm(v_def.field_type, v_value);
        if v_norm is not null and exists (select 1 from app.custom_unique_values u
                                           where u.field_id = v_def.id and u.norm_value = v_norm
                                             and u.record_id <> coalesce(v_link.lead_id, v_link.contact_id)) then
          v_skipped := v_skipped || v_def.label;
          continue;
        end if;
      end if;
      v_custom := v_custom || jsonb_build_object(v_def.key, v_value);
      v_changed := v_changed || v_def.label;
    else
      continue when v_value is null;
      if jsonb_typeof(v_value) <> 'string' then
        raise exception 'invalid field: %', v_key using errcode = '22023';
      end if;
      v_text := btrim(v_value #>> '{}');
      -- control, direction and zero-width characters never enter a built-in field (SGN-02's class)
      if v_text ~ '[[:cntrl:]]' or v_text ~ app.document_invisible_class() then
        raise exception 'invalid field: %', v_key using errcode = '22023';
      end if;
      -- the email and phone are filled only when the record holds none; a different typed value is kept as skipped
      if v_key in ('email', 'phone') and coalesce(btrim(v_row ->> v_key), '') <> '' then
        if lower(btrim(v_row ->> v_key)) is distinct from lower(v_text) then
          v_skipped := v_skipped || app.prefill_builtin_label(v_key);
        end if;
        continue;
      end if;
      if v_key = 'email' then
        v_text := lower(v_text);
        if char_length(v_text) > 254 or v_text !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
          raise exception 'invalid email address' using errcode = '22023';
        end if;
      elsif v_key = 'phone' then
        if char_length(v_text) > 40 or app.normalize_phone(v_text) is null then
          raise exception 'invalid phone' using errcode = '22023';
        end if;
      elsif v_key = 'birth_date' then
        if v_text !~ '^\d{4}-\d{2}-\d{2}$' then
          raise exception 'invalid birth date' using errcode = '22023';
        end if;
        begin
          v_date := v_text::date;
        exception when others then
          raise exception 'invalid birth date' using errcode = '22023';
        end;
        -- RVW-115: "today" in the business's own time zone, as every other date rule
        if v_date < date '1900-01-01' or v_date > (now() at time zone app.intake_zone(
             (select o.timezone from public.organizations o where o.id = v_link.organization_id)))::date then
          raise exception 'invalid birth date' using errcode = '22023';
        end if;
      elsif char_length(v_text) > 200 then
        raise exception 'invalid field: %', v_key using errcode = '22023';
      end if;
      -- owner (594) ג (021424): a lead's company name to or from a company with a price list is written only when the link's
      -- maker, judged now, may set it (an active owner, admin or catalog editor); else it is skipped like a read-only field
      if v_key = 'company_name' and v_link.lead_id is not null
         and lower(btrim(coalesce(v_row ->> 'company_name', ''))) is distinct from lower(v_text)
         and (app.company_has_price_list(v_link.organization_id, app.company_name_match(v_link.organization_id, v_text))
              or app.company_has_price_list(v_link.organization_id,
                                            app.company_name_match(v_link.organization_id, v_row ->> 'company_name')))
         and not app.member_may_set_price_list(v_link.organization_id, v_link.created_by) then
        v_skipped := v_skipped || app.prefill_builtin_label(v_key);
        continue;
      end if;
      continue when (v_row ->> v_key) is not distinct from v_text;
      v_set := v_set || jsonb_build_object(v_key, v_text);
      v_changed := v_changed || app.prefill_builtin_label(v_key);
    end if;
  end loop;

  if v_set <> '{}'::jsonb or v_custom <> '{}'::jsonb then
    begin
      -- FLD-07: judged now, so a value another transaction took meanwhile answers here instead of failing at commit
      set constraints app.custom_unique_values_value immediate;
      if v_link.lead_id is not null then
        update public.leads r set
          full_name = case when v_set ? 'full_name' then v_set ->> 'full_name' else r.full_name end,
          phone = case when v_set ? 'phone' then v_set ->> 'phone' else r.phone end,
          email = case when v_set ? 'email' then v_set ->> 'email' else r.email end,
          company_name = case when v_set ? 'company_name' then v_set ->> 'company_name' else r.company_name end,
          job_title = case when v_set ? 'job_title' then v_set ->> 'job_title' else r.job_title end,
          custom_fields = case when v_custom <> '{}'::jsonb then coalesce(r.custom_fields, '{}'::jsonb) || v_custom else r.custom_fields end
         where r.organization_id = v_link.organization_id and r.id = v_link.lead_id;
      else
        update public.contacts r set
          first_name = case when v_set ? 'first_name' then v_set ->> 'first_name' else r.first_name end,
          last_name = case when v_set ? 'last_name' then v_set ->> 'last_name' else r.last_name end,
          phone = case when v_set ? 'phone' then v_set ->> 'phone' else r.phone end,
          email = case when v_set ? 'email' then v_set ->> 'email' else r.email end,
          job_title = case when v_set ? 'job_title' then v_set ->> 'job_title' else r.job_title end,
          address_line = case when v_set ? 'address_line' then v_set ->> 'address_line' else r.address_line end,
          city = case when v_set ? 'city' then v_set ->> 'city' else r.city end,
          birth_date = case when v_set ? 'birth_date' then (v_set ->> 'birth_date')::date else r.birth_date end,
          custom_fields = case when v_custom <> '{}'::jsonb then coalesce(r.custom_fields, '{}'::jsonb) || v_custom else r.custom_fields end
         where r.organization_id = v_link.organization_id and r.id = v_link.contact_id;
      end if;
      set constraints app.custom_unique_values_value deferred;
    exception
      when unique_violation then
        set constraints app.custom_unique_values_value deferred;
        return jsonb_build_object('status', 'invalid', 'reason', 'unique');
      when others then
        -- any other refusal of the write (a constraint, a trigger): answered, so the counters stay; nothing personal
        set constraints app.custom_unique_values_value deferred;
        return jsonb_build_object('status', 'error');
    end;
  end if;

  update app.prefill_links l set submitted_at = now() where l.id = v_link.id;

  -- the timeline: the template's name and the fields' labels only, never a value; no author (part three's guard)
  v_body := 'הלקוח מילא את הטופס: ' || v_form.name
            || case when cardinality(v_changed) > 0 then ' · עודכנו: ' || array_to_string(v_changed, ', ') else ' · ללא שינויים' end
            || case when cardinality(v_skipped) > 0 then ' · לא עודכנו: ' || array_to_string(v_skipped, ', ') else '' end;
  insert into public.activities (organization_id, type, lead_id, contact_id, body, metadata, created_by)
  values (v_link.organization_id, 'system', v_link.lead_id, v_link.contact_id, left(v_body, 2000),
          jsonb_build_object('kind', 'prefill_submitted', 'prefill_link_id', v_link.id, 'form_name', v_form.name,
                             'changed', to_jsonb(v_changed), 'skipped', to_jsonb(v_skipped)), null);

  -- the notice: the template's name only
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select v_link.organization_id, t, 'system', 'הלקוח מילא טופס השלמת פרטים', v_form.name, v_type,
         coalesce(v_link.lead_id, v_link.contact_id)
    from app.prefill_notice_targets(v_link) t;

  return jsonb_build_object('status', 'saved', 'skipped', to_jsonb(v_skipped));
  exception when sqlstate '22023' then
    -- the fixed English messages of the checks above: a field's key at most, never a value
    return jsonb_build_object('status', 'invalid', 'error', sqlerrm);
  end;
end;
$$;
