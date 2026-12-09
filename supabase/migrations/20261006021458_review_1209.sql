-- =============================================================================
-- Weekly review of 9 December 2026: RVW-170, RVW-175, RVW-176, RVW-179, RVW-180
-- =============================================================================
-- RVW-170 (high): app.deal_lines_check (018500's body, only its outsider guard changed) asks the same rule as the
-- deal_lines policies since 021447: app.can_edit_record on the deal, or an edit share of the deal (app.my_shares). Before,
-- a REC-12 shared editor passed RLS but the trigger returned early, so their line skipped the cap, the one VAT mode, the
-- plan flags, the offerable-product rule, the price list's name and the stored line total (left 0, or the old amount).
-- A real outsider still gets RLS's plain 42501 and learns nothing from the trigger.
-- RVW-176 (low): app.api_as_write (021452's body plus the marked lines) keeps only tag_ids that are tags of the business,
-- as public.change_record_tags does; any other id (another business's tag, or nothing) is dropped. app.api_inner_ok pins
-- the new md5 (021452's body otherwise), the hand-over to authenticated and the exact ACL are as in 021452.
-- RVW-180 (low): the advisory lock of a company upsert by tax_id is keyed by the number trimmed and without leading zeros,
-- never by the body's country, so racing upserts of one number with and without a country meet on the same lock.
-- Redefined functions keep their grants (create or replace). Every statement is safe to run twice; no statement deletes.

-- RVW-170
create or replace function app.deal_lines_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_mode boolean;
  v_kind text;
  v_active boolean;
  v_archived timestamptz;
  v_name text;
  v_totals jsonb;
begin
  -- A person who may not edit this deal is refused by RLS (42501) right after this
  -- trigger; answering here would tell them about the plan or the catalog.
  -- auth.uid(), not current_user: inside a definer current_user is the owner.
  -- RVW-170: the same rule as the deal_lines policies (021447): the deal's editors and the members it is shared with
  -- for editing (REC-12), so a shared editor's line is judged and totalled like anyone else's
  if auth.uid() is not null and not exists (
       select 1 from public.deals d
        where d.organization_id = new.organization_id and d.id = new.deal_id
          and (app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
               or ((d.organization_id, d.id) in (select s.organization_id, s.id from app.my_shares('deal', 'edit') s)))) then
    new.price_includes_vat := coalesce(new.price_includes_vat, false);
    return new;
  end if;

  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('deal_lines:' || new.deal_id::text, 0));
    if (select count(*) from public.deal_lines l
         where l.organization_id = new.organization_id and l.deal_id = new.deal_id) >= 200 then
      raise exception 'at most 200 lines in a deal' using errcode = 'P0001', hint = 'deal_lines:max';
    end if;
    -- one VAT mode per deal: its lines', else the business's setting
    select l.price_includes_vat into v_mode
      from public.deal_lines l
     where l.organization_id = new.organization_id and l.deal_id = new.deal_id
     order by l.created_at, l.id
     limit 1;
    if not found then
      v_mode := coalesce((select s.prices_include_vat from public.org_document_settings s
                           where s.organization_id = new.organization_id), false);
    end if;
    if new.price_includes_vat is null then
      new.price_includes_vat := v_mode;
    elsif new.price_includes_vat <> v_mode then
      raise exception 'the line is priced in another VAT mode than the deal' using errcode = 'P0001', hint = 'deal_lines:vat_mode';
    end if;

    if new.product_id is not null then
      if not app.org_has_feature(new.organization_id, 'products') then
        raise exception 'products are not in this plan' using errcode = 'P0001', hint = 'feature:products';
      end if;
      select p.vat_kind, p.is_active, p.archived_at into v_kind, v_active, v_archived
        from public.products p
       where p.organization_id = new.organization_id and p.id = new.product_id;
      if found then
        -- a person adds only an offerable product (PRD-02); a server copy keeps what it copies
        if auth.uid() is not null and (not v_active or v_archived is not null) then
          raise exception 'the product cannot be offered' using errcode = 'P0001', hint = 'deal_lines:product';
        end if;
        new.vat_exempt := v_kind <> 'taxable';
      end if;
      -- not found: the foreign key refuses the row (23503)
    else
      -- a free line: the person's choice
      new.vat_exempt := coalesce(new.vat_exempt, false);
    end if;
  else
    -- the deal, the product and the mode never change on a line; a product line's
    -- exemption is the product's, a free line's is the person's
    new.organization_id := old.organization_id;
    new.deal_id := old.deal_id;
    new.product_id := old.product_id;
    new.price_includes_vat := old.price_includes_vat;
    if old.product_id is not null then
      new.vat_exempt := old.vat_exempt;
    else
      new.vat_exempt := coalesce(new.vat_exempt, old.vat_exempt);
    end if;
  end if;

  if (new.discount_bp is not null or new.discount_agorot is not null)
     and (tg_op = 'INSERT' or new.discount_bp is distinct from old.discount_bp
          or new.discount_agorot is distinct from old.discount_agorot)
     and not app.org_has_feature(new.organization_id, 'discounts') then
    raise exception 'discounts are not in this plan' using errcode = 'P0001', hint = 'feature:discounts';
  end if;

  -- which price list set the price; its name is kept with the line. The source is a
  -- person's claim (informational), held to its shape here for a person's write.
  if new.price_source <> 'price_list' then
    if new.price_list_id is not null and auth.uid() is not null then
      raise exception 'only a price from a price list names a list' using errcode = 'P0001', hint = 'deal_lines:price_list';
    end if;
    new.price_list_id := null;
    new.price_list_name := null;
  elsif new.price_list_id is not null
        and (tg_op = 'INSERT' or new.price_list_id is distinct from old.price_list_id) then
    if not app.org_has_feature(new.organization_id, 'price_lists') then
      raise exception 'price lists are not in this plan' using errcode = 'P0001', hint = 'feature:price_lists';
    end if;
    select l.name into v_name
      from public.price_lists l
     where l.organization_id = new.organization_id and l.id = new.price_list_id;
    new.price_list_name := v_name;
  elsif tg_op = 'INSERT' then
    raise exception 'a price from a price list names the list' using errcode = 'P0001', hint = 'deal_lines:price_list';
  elsif old.price_list_id is not null and new.price_list_id is null
        and not exists (select 1 from public.price_lists l
                         where l.organization_id = old.organization_id and l.id = old.price_list_id) then
    -- the list was removed (on delete set null): the name stays, as it was used
    new.price_list_name := old.price_list_name;
  elsif new.price_list_id is null and old.price_source = 'price_list' and old.price_list_id is null then
    -- its list was removed earlier: the line keeps the name it was priced by
    new.price_list_name := old.price_list_name;
  elsif new.price_list_id is null then
    raise exception 'a price from a price list names the list' using errcode = 'P0001', hint = 'deal_lines:price_list';
  else
    new.price_list_name := old.price_list_name;
  end if;

  -- the line's amount by the one totals rule (TAX-05), as typed in the line's mode
  v_totals := app.document_totals(
    jsonb_build_array(jsonb_build_object(
      'quantity', new.quantity,
      'unit_price_agorot', new.unit_price_agorot,
      'discount_bp', new.discount_bp,
      'discount_agorot', new.discount_agorot,
      'vat_exempt', new.vat_exempt)),
    0, new.price_includes_vat);
  new.total_agorot := (v_totals #>> '{lines,0,total_agorot}')::bigint;
  return new;
end;
$$;
revoke all on function app.deal_lines_check() from public, anon, authenticated;


-- RVW-176 (and RVW-180 below): the API's write as the member
create or replace function app.api_as_write(
  p_org uuid, p_table text, p_op text, p_id uuid, p_body jsonb, p_read_cols text[], p_match text
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_op     text := p_op;
  v_id     uuid := p_id;
  v_body   jsonb := coalesce(p_body, '{}'::jsonb);
  v_live   text;
  v_ids    uuid[];
  v_cols   text;
  v_n      integer;
  v_done   uuid;
  v_row    jsonb;
  v_status integer := 200;
  v_result text;
  v_try    integer := 0;
  v_con    text;
begin
  v_live := case p_table
    when 'leads' then ' and t.deleted_at is null' when 'contacts' then ' and t.deleted_at is null'
    when 'companies' then ' and t.deleted_at is null' when 'deals' then ' and t.deleted_at is null'
    when 'tasks' then ' and t.deleted_at is null' when 'activities' then ' and t.type = ''note''' when 'products' then '' end;
  if v_live is null then
    raise exception 'unknown table' using errcode = 'XX000';
  end if;
  loop
    v_try := v_try + 1;
    v_op := p_op;
    v_id := p_id;
    v_body := coalesce(p_body, '{}'::jsonb);
    -- RVW-176: tag_ids keeps only tags of this business (the rule of public.change_record_tags); any other id is dropped
    if jsonb_typeof(v_body -> 'tag_ids') = 'array' then
      v_body := jsonb_set(v_body, '{tag_ids}', coalesce((
        select jsonb_agg(t.id order by t.id) from public.tags t
         where t.organization_id = p_org
           and t.id::text in (select lower(e) from jsonb_array_elements_text(v_body -> 'tag_ids') e)), '[]'::jsonb));
    end if;
    if v_op = 'upsert' then
      if p_match = 'external_id' then
        execute format('select array_agg(s.id) from (select t.id from public.%I t where t.organization_id = $1%s
                          and t.external_id = $2 limit 2) s', p_table, v_live) into v_ids using p_org, v_body ->> 'external_id';
      elsif p_match = 'phone' and p_table = 'contacts' then
        -- CON-01: a contact's further phones match too (as public.contact_channel_matches)
        select array_agg(s.id) into v_ids from (
          select c.id from public.contacts c
           where c.organization_id = p_org and c.deleted_at is null
             and app.normalize_phone(v_body ->> 'phone') is not null
             and (c.phone_e164 = app.normalize_phone(v_body ->> 'phone')
                  or c.id in (select ch.contact_id from public.contact_channels ch
                               where ch.organization_id = p_org
                                 and ch.value_e164 = app.normalize_phone(v_body ->> 'phone')))
           limit 2) s;
      elsif p_match = 'phone' and p_table = 'leads' then
        select array_agg(s.id) into v_ids from (
          select l.id from public.leads l
           where l.organization_id = p_org and l.deleted_at is null
             and l.phone_e164 = app.normalize_phone(v_body ->> 'phone') limit 2) s;
      elsif p_match = 'email' and p_table in ('leads', 'contacts') then
        execute format('select array_agg(s.id) from (select t.id from public.%I t where t.organization_id = $1 and t.deleted_at is null
                          and t.email = nullif(lower(btrim($2)), %L) limit 2) s', p_table, '') into v_ids using p_org, v_body ->> 'email';
      elsif p_match = 'tax_id' and p_table = 'companies' then
        -- M1: compared in the stored form for each company's country; L1: one upsert of a number at a time per
        -- business, so two racing calls never both create (the lock holds to the end of the call's transaction)
        -- RVW-180: the lock key does not depend on the body's country (the match is by each row's country), so two forms
        -- of one number, with and without a country, take the same lock: trimmed, leading zeros dropped
        perform pg_advisory_xact_lock(hashtextextended('api_company_tax_id:' || p_org::text || ':'
          || ltrim(btrim(v_body ->> 'tax_id', E' \t\r\n'), '0'), 0));
        select array_agg(s.id) into v_ids from (
          select c.id from public.companies c
           where c.organization_id = p_org and c.deleted_at is null
             and nullif(btrim(v_body ->> 'tax_id'), '') is not null
             and c.tax_id = app.company_tax_id_norm(v_body ->> 'tax_id', c.country) limit 2) s;
      elsif p_match = 'sku' and p_table = 'products' then
        -- products_sku_idx: one SKU per business without case, archived products included
        select array_agg(s.id) into v_ids from (
          select p.id from public.products p
           where p.organization_id = p_org and p.sku is not null
             and lower(p.sku) = lower(btrim(v_body ->> 'sku')) limit 2) s;
      else
        raise exception 'unknown match' using errcode = '22023', hint = 'api:match_missing';
      end if;
      if coalesce(cardinality(v_ids), 0) > 1 then
        raise exception 'more than one record matches' using errcode = 'P0001', hint = 'api:ambiguous_match';
      end if;
      if coalesce(cardinality(v_ids), 0) = 1 then
        v_op := 'update';
        v_id := v_ids[1];
      else
        v_op := 'create';
      end if;
    end if;

    if v_op = 'create' then
      -- a lead takes the business's default status when none is sent (as the app's form)
      if p_table = 'leads' and not v_body ? 'status_id' then
        v_body := v_body || jsonb_build_object('status_id',
          (select s.id from public.lead_statuses s where s.organization_id = p_org and s.is_default limit 1));
      end if;
      -- a deal: the stage's pipeline; else the default pipeline, among those the member may add deals to first (PRM-04's
      -- own app.my_pipeline_limits, which the deals policies read), else the first by position; its first open stage
      if p_table = 'deals' then
        if not v_body ? 'pipeline_id' and v_body ? 'stage_id' then
          v_body := v_body || jsonb_build_object('pipeline_id',
            (select s.pipeline_id from public.stages s where s.organization_id = p_org and s.id = (v_body ->> 'stage_id')::uuid));
        end if;
        if not v_body ? 'pipeline_id' then
          v_body := v_body || jsonb_build_object('pipeline_id',
            (select p.id from public.pipelines p where p.organization_id = p_org and p.deleted_at is null
              order by (p.organization_id, p.id) in (select l.organization_id, l.pipeline_id from app.my_pipeline_limits() l),
                       p.is_default desc, p.position, p.id limit 1));
        end if;
        if not v_body ? 'stage_id' then
          v_body := v_body || jsonb_build_object('stage_id',
            (select s.id from public.stages s where s.organization_id = p_org and s.pipeline_id = (v_body ->> 'pipeline_id')::uuid
                and s.kind = 'open' order by s.position, s.id limit 1));
        end if;
      end if;
      -- a note is an activity of type note
      if p_table = 'activities' then
        v_body := v_body || jsonb_build_object('type', 'note');
      end if;
      select string_agg(format('%I', k), ', ' order by k) into v_cols from jsonb_object_keys(v_body) k;
      begin
        execute format('insert into public.%1$I (organization_id%2$s) select $1%2$s from jsonb_populate_record(null::public.%1$I, $2) returning id',
                       p_table, coalesce(', ' || v_cols, ''))
          into v_id using p_org, v_body;
      exception when unique_violation then
        get stacked diagnostics v_con = constraint_name;
        -- another request made the same external_id (or sku) first: match it once more and update it
        if p_op = 'upsert' and v_try = 1
           and ((p_match = 'external_id' and v_con = p_table || '_external_id_key')
                or (p_match = 'sku' and v_con = 'products_sku_idx')) then
          continue;
        end if;
        raise;
      end;
      v_status := 201;
      v_result := 'created';
    else
      execute format('select count(*) from public.%I t where t.organization_id = $1 and t.id = $2%s', p_table, v_live)
        into v_n using p_org, v_id;
      if v_n = 0 then
        raise exception 'not found' using errcode = 'P0001', hint = 'api:not_found';
      end if;
      if v_op = 'delete' then
        if p_table = 'activities' then
          raise exception 'not permitted' using errcode = 'P0001', hint = 'api:forbidden';
        elsif p_table = 'products' then
          -- no bin: the app's archive (products_archive_stamp keeps the first time)
          execute 'update public.products t set archived_at = now() where t.organization_id = $1 and t.id = $2 returning t.id'
            into v_done using p_org, v_id;
          v_result := 'archived';
        else
          execute format('update public.%I t set deleted_at = now() where t.organization_id = $1 and t.id = $2 and t.deleted_at is null returning t.id', p_table)
            into v_done using p_org, v_id;
          v_result := 'deleted';
        end if;
        if v_done is null then
          raise exception 'not permitted' using errcode = 'P0001', hint = 'api:forbidden';
        end if;
      else
        -- custom fields are merged, never replaced (FXD-04: the *_cf_merge trigger)
        if v_body ? 'custom_fields' and jsonb_typeof(v_body -> 'custom_fields') = 'object' then
          v_body := jsonb_set(v_body, '{custom_fields}', jsonb_build_object('$merge', v_body -> 'custom_fields'));
        end if;
        select string_agg(format('%I', k), ', ' order by k) into v_cols from jsonb_object_keys(v_body) k;
        if v_cols is not null then
          execute format('update public.%1$I t set (%2$s) = (select %2$s from jsonb_populate_record(null::public.%1$I, $3))
                           where t.organization_id = $1 and t.id = $2%3$s returning t.id', p_table, v_cols, v_live)
            into v_done using p_org, v_id, v_body;
          if v_done is null then
            raise exception 'not permitted' using errcode = 'P0001', hint = 'api:forbidden';
          end if;
        end if;
        v_result := 'updated';
      end if;
    end if;
    exit;
  end loop;

  -- the commit-time checks of what was written, now (their errors are mapped by app.api_call), then deferred again
  if p_table = 'contacts' then
    set constraints app."A_custom_unique_values_message", app.custom_unique_values_value, public.contacts_credit_companies, public.contacts_customer_debt,
                    public.contacts_customer_facts immediate;
    set constraints app."A_custom_unique_values_message", app.custom_unique_values_value, public.contacts_credit_companies, public.contacts_customer_debt,
                    public.contacts_customer_facts deferred;
  elsif p_table = 'deals' then
    set constraints app."A_custom_unique_values_message", app.custom_unique_values_value, public.deals_credit_companies, public.deals_customer_debt,
                    public.deals_customer_facts immediate;
    set constraints app."A_custom_unique_values_message", app.custom_unique_values_value, public.deals_credit_companies, public.deals_customer_debt,
                    public.deals_customer_facts deferred;
  else
    set constraints app."A_custom_unique_values_message", app.custom_unique_values_value immediate;
    set constraints app."A_custom_unique_values_message", app.custom_unique_values_value deferred;
  end if;

  if v_result = 'deleted' then
    return jsonb_build_object('status', 200, 'data', jsonb_build_object('id', v_id, 'in_recycle_bin', true), 'result', 'deleted');
  end if;
  execute format(
    'select (select jsonb_object_agg(e.key, e.value) from jsonb_each(to_jsonb(t)) e where e.key = any($3))
       from public.%I t where t.organization_id = $1 and t.id = $2', p_table)
    into v_row using p_org, v_id, p_read_cols;
  return jsonb_build_object('status', v_status, 'data', coalesce(v_row, jsonb_build_object('id', v_id)), 'result', v_result);
end;
$$;

-- the same hand-over as 021450 (a no-op once authenticated owns them; one block, atomic in autocommit)
do $$
begin
  grant create on schema app to authenticated;
  alter function app.api_as_write(uuid, text, text, uuid, jsonb, text[], text) owner to authenticated;
  revoke create on schema app from authenticated;
end;
$$;
revoke all on function app.api_as_write(uuid, text, text, uuid, jsonb, text[], text) from public, anon, authenticated, service_role;
grant execute on function app.api_as_write(uuid, text, text, uuid, jsonb, text[], text) to postgres;

-- the pinned md5 of the inner functions (021452's body; api_as_write's md5 changed)
create or replace function app.api_inner_ok(p_fn regprocedure) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = p_fn
       and p.proowner = 'authenticated'::regrole
       and p.prosecdef
       and p.proconfig = array['search_path=""']::text[]
       and p.proacl::text[] = array['postgres=X/authenticated']::text[]
       and not pg_catalog.has_function_privilege('authenticated', p.oid, 'execute')
       and md5(p.prosrc) = case p.proname
             when 'api_as_list' then '1a6ca0ba489ec583aac0bff9743a82ce'
             when 'api_as_get' then '3a058daeb0ec28af70d0b222721e3d8f'
             when 'api_as_write' then 'ec9384b7844d9beb5494559cf1d453df'
           end)
$$;
revoke all on function app.api_inner_ok(regprocedure) from public, anon, authenticated;
