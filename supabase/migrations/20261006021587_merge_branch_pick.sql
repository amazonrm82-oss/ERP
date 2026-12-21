-- =============================================================================
-- RVW-154 (א) (review of 1 December 2026): a lead's branch (BRN-01/02) is a merge pick
-- =============================================================================
-- public.merge_records (021426, unchanged) takes only the columns app.merge_columns names; leads.branch_id was not one, so
-- a merge always kept the kept lead's branch. It is now a lead pick (the merge screen's "סניף"). Deals carry a branch too,
-- but deals are never merged (app.merge_columns knows lead, contact and company), and contacts and companies hold no branch.
-- merge_records writes the picks as the server (security definer), so app.branch_pick_check (021405), which judges only an
-- `authenticated` write, does not run for them; app.merge_pick_check (021426's body plus the marked block) judges a pick of a
-- branch other than the kept lead's by a person's rule instead: the plan key `branches` (hint feature:branches) and an
-- active branch of the business (hint branch:inactive). Picking an empty branch, or the same one, changes nothing it must
-- judge and passes, as clearing a branch does for a person.
-- Grants unchanged (app.merge_columns: authenticated may execute; app.merge_pick_check: nobody). No statement starts with
-- drop; no row is removed. Safe to run twice.
-- =============================================================================

create or replace function app.merge_columns(p_type text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_type
    when 'lead' then array['full_name', 'email', 'phone', 'company_name', 'job_title', 'status_id', 'disqualify_reason',
                           'source_id', 'campaign', 'message', 'budget_agorot', 'owner_id',
                           'preferred_locale', 'preferred_channel', 'preferred_channel_source', 'requested_product_id',
                           'branch_id']
    when 'contact' then array['first_name', 'last_name', 'email', 'email_type', 'phone', 'phone_type', 'job_title', 'company_id',
                              'source_id', 'address_line', 'city', 'birth_date', 'owner_id', 'type_id',
                              'preferred_locale', 'preferred_channel', 'preferred_channel_source',
                              'billing_name', 'billing_tax_id', 'billing_address', 'shipping_address', 'billing_email',
                              'payment_terms', 'payment_days', 'price_list_id']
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
