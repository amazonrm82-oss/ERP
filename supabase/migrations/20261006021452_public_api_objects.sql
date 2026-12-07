-- =============================================================================
-- API-02 (second slice): companies, deals, tasks, notes and products in the public REST API
-- =============================================================================
-- The first slice (20261006021450_public_api.sql) served leads and contacts; this file adds the other five objects of
-- API-01's closed list (app.api_key_objects) with EXACTLY the reviewed pattern of 021450: the six service_role definers
-- public.api_list|get|create|update|delete|upsert (unchanged here), app.api_call (redefined from 021450's body), the key
-- check app.api_key_check (unchanged: it reads app.api_objects), public.api_rate_take first (unchanged), and the three
-- inner functions app.api_as_list|get|write, security definer OWNED BY THE ROLE authenticated, executable by postgres
-- only, redefined here from 021450's bodies with the same signatures, so the member's own RLS (PRM-03 custom roles,
-- PRM-04 pipeline rules on deals, REC-12 shares, HEB-08 deputies), column grants and person-only triggers decide. Before
-- and after each inner call app.api_inner_stamp checks the catalogue row against app.api_inner_ok, whose pinned md5 of the
-- three bodies is renewed here. Idempotency rows keep {id, result} only; a closed business refuses every call; an
-- external_id clash answers the neutral 409.
--
-- What is new, per object (the lists are closed, mirrored by src/features/public-api/fields.ts):
--   company  -> public.companies: recycle bin (DELETE = deleted_at, guard_soft_delete decides); new column external_id;
--               tax_id is matched and filtered in its stored form (app.company_tax_id_norm, M1), a tax_id upsert holds a
--               per-business advisory lock on the number (L1);
--               with the companies module off (org_modules) create and upsert answer 403 module_off, as leads (lead's
--               choice, 7 December 2026); reads, changes and the bin keep working;
--               upsert by external_id or tax_id (exact, trimmed). Not by name: names are not unique and a near-duplicate
--               would silently update the wrong company; an ambiguous tax_id answers 409 ambiguous_match.
--   deal     -> public.deals: recycle bin; new column external_id; upsert by external_id only. A new deal with no
--               pipeline_id takes the default pipeline (pipelines a PRM-04 rule closes to the member come last), with no
--               stage_id the first open stage of it; status is derived from the stage (deals_sync_stage). PRM-04 is the RESTRICTIVE
--               policies, so nothing is added. A move into a won stage meets the approval triggers as the member
--               (deals_sync_stage_won_approval, deals_zz_customer_approval run for current_user authenticated): a refusal
--               (hint approval:*) answers 403 approval_required with the hint; the API never asks for or bypasses one.
--   task     -> public.tasks: recycle bin; no external_id and no upsert (a task is a piece of work, not a synced entity:
--               an outside system keeps the id this API answers).
--   note     -> public.activities of type 'note' only (the API sets the type; every read, change and the "not found"
--               count are limited to type note). Exactly one of lead_id, contact_id, company_id, deal_id, fixed at
--               creation (activities' update grant has no link columns, so they are create-only and refused on update
--               with 422 unknown_field). Never private from the API (is_private is read, never written: a private note is
--               a person's choice in the app). A body holding a mention token (the grammar of app.mention_ids, REC-02) is
--               refused, 422 mention_not_allowed: a mention notifies a colleague, which an outside system must not do in a
--               member's name. activities_edit_window applies (author only, 24 hours; 403 with its hint). No DELETE: a
--               note is deleted for real in the app (no bin), and this file may not hold a delete statement (the
--               connector); deleting notes waits for the owner (405 method_not_allowed).
--   product  -> public.products: catalog rights (products_insert/update: app.can_edit_catalog, the products plan key;
--               trigger products_quota for max_products) as the member; no bin, so DELETE archives (archived_at, the
--               app's own archive; products_archive_stamp keeps the first time), answering result 'archived'; archived
--               products stay readable (they sit on documents). New column external_id; upsert by external_id or sku
--               (case-insensitive, as products_sku_idx, archived products included because the SKU stays taken).
-- Every statement is safe to run twice; no statement deletes.

-- ----------------------------------------------------------------------------
-- The inner functions stay owned by authenticated: CREATE OR REPLACE needs the migration's role to hold that role's
-- privileges (inheritance), and the hand-over block below to SET it. Refuse clearly before anything changes.
-- ----------------------------------------------------------------------------
do $$
begin
  if not pg_has_role(current_user, 'authenticated', 'SET') or not pg_has_role(current_user, 'authenticated', 'USAGE') then
    raise exception 'API-02: the migration role must hold the privileges of authenticated (the inner API functions are owned by it)';
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- An outside system's id, per business (companies, deals, products)
-- ----------------------------------------------------------------------------
alter table public.companies add column if not exists external_id text;
alter table public.deals add column if not exists external_id text;
alter table public.products add column if not exists external_id text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'companies_external_id_shape') then
    alter table public.companies add constraint companies_external_id_shape
      check (external_id is null or (char_length(external_id) between 1 and 200 and external_id ~ '^[!-~]+$'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'deals_external_id_shape') then
    alter table public.deals add constraint deals_external_id_shape
      check (external_id is null or (char_length(external_id) between 1 and 200 and external_id ~ '^[!-~]+$'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'products_external_id_shape') then
    alter table public.products add constraint products_external_id_shape
      check (external_id is null or (char_length(external_id) between 1 and 200 and external_id ~ '^[!-~]+$'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'companies_external_id_key') then
    alter table public.companies add constraint companies_external_id_key unique (organization_id, external_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'deals_external_id_key') then
    alter table public.deals add constraint deals_external_id_key unique (organization_id, external_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'products_external_id_key') then
    alter table public.products add constraint products_external_id_key unique (organization_id, external_id);
  end if;
end;
$$;
comment on column public.companies.external_id is 'API-02: an outside system''s id of the company, unique per business; upsert matches by it';
comment on column public.deals.external_id is 'API-02: an outside system''s id of the deal, unique per business; upsert matches by it';
comment on column public.products.external_id is 'API-02: an outside system''s id of the product, unique per business; upsert matches by it';
-- companies and deals have table-level insert/update grants (the new column is covered); products has column grants
grant insert (external_id), update (external_id) on public.products to authenticated;

-- ----------------------------------------------------------------------------
-- M1 (independent review): a company's number in its stored form, the one rule. An Israeli number (country IL) of 1..9
-- digits is padded to 9 (as app.valid_israeli_id judges it), anything else trimmed of white space. The API's upsert match
-- and list filter compare with it; the person-write trigger app.check_company_tax_id (007800's body, now calling it)
-- stores it. Pure, so authenticated may run it (the inner API functions and the invoker trigger run as that role).
-- ----------------------------------------------------------------------------
create or replace function app.company_tax_id_norm(p_value text, p_country text) returns text
language sql immutable
set search_path = ''
as $$
  select case
    when p_value is null then null
    when p_country is distinct from 'IL' then btrim(p_value, E' \t\r\n')
    when btrim(p_value, E' \t\r\n') ~ '^[0-9]{1,9}$' then lpad(btrim(p_value, E' \t\r\n'), 9, '0')
    else btrim(p_value, E' \t\r\n')
  end
$$;
revoke all on function app.company_tax_id_norm(text, text) from public, anon, authenticated;
grant execute on function app.company_tax_id_norm(text, text) to authenticated;

create or replace function app.check_company_tax_id() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  -- security invoker on purpose: current_user tells a browser write from a server one
  if current_user not in ('authenticated', 'anon') or new.tax_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.tax_id is not distinct from old.tax_id and new.country is not distinct from old.country then
    return new;
  end if;
  if new.country is distinct from 'IL' then
    new.tax_id := app.company_tax_id_norm(new.tax_id, new.country);
    if new.tax_id !~ '^[A-Za-z0-9 ./-]{2,30}$' then
      raise exception 'invalid company number' using errcode = 'P0001', hint = 'tax_id:invalid_foreign';
    end if;
    return new;
  end if;
  if not app.valid_israeli_id(new.tax_id) then
    raise exception 'invalid company number' using errcode = 'P0001', hint = 'tax_id:invalid';
  end if;
  new.tax_id := app.company_tax_id_norm(new.tax_id, 'IL');
  return new;
end;
$$;
revoke all on function app.check_company_tax_id() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Fixed lists (021450's bodies plus the five objects; the route's mirror is src/features/public-api/fields.ts)
-- ----------------------------------------------------------------------------
create or replace function app.api_objects() returns text[]
language sql immutable
set search_path = ''
as $$ select array['lead', 'contact', 'company', 'deal', 'task', 'note', 'product']::text[] $$;
revoke all on function app.api_objects() from public, anon, authenticated;

create or replace function app.api_table(p_object text) returns text
language sql immutable
set search_path = ''
as $$
  select case p_object when 'lead' then 'leads' when 'contact' then 'contacts' when 'company' then 'companies'
                       when 'deal' then 'deals' when 'task' then 'tasks' when 'note' then 'activities'
                       when 'product' then 'products' end
$$;
revoke all on function app.api_table(text) from public, anon, authenticated;

-- what a caller may write (anything else = 422 unknown_field); custom_fields is merged on update (FXD-04)
create or replace function app.api_write_fields(p_object text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_object
    when 'lead' then array['full_name', 'email', 'phone', 'company_name', 'job_title', 'status_id', 'source_id', 'campaign',
                           'message', 'budget_agorot', 'owner_id', 'team_id', 'tag_ids', 'custom_fields', 'preferred_channel',
                           'preferred_locale', 'gender', 'requested_product_id', 'disqualify_reason', 'external_id']
    when 'contact' then array['first_name', 'last_name', 'email', 'phone', 'job_title', 'contact_type', 'company_id', 'source_id',
                              'type_id', 'address_line', 'city', 'birth_date', 'owner_id', 'team_id', 'tag_ids', 'custom_fields',
                              'preferred_channel', 'preferred_locale', 'gender', 'external_id']
    when 'company' then array['name', 'tax_id', 'company_type', 'type_id', 'industry', 'size', 'website', 'email', 'phone',
                              'address_line', 'city', 'postal_code', 'country', 'parent_company_id', 'owner_id', 'team_id', 'tag_ids',
                              'custom_fields', 'billing_name', 'billing_address', 'shipping_address', 'billing_email',
                              'payment_terms', 'payment_days', 'price_list_id', 'external_id']
    when 'deal' then array['name', 'amount_agorot', 'pipeline_id', 'stage_id', 'probability', 'expected_close_date', 'closed_at',
                           'lost_reason', 'lost_reason_id', 'competitor', 'contact_id', 'company_id', 'source_id', 'owner_id',
                           'team_id', 'tag_ids', 'custom_fields', 'snoozed_until', 'billing_kind', 'recurring_amount_agorot',
                           'recurring_start_date', 'renewal_date', 'branch_id', 'external_id']
    when 'task' then array['title', 'description', 'task_type', 'activity_type_id', 'due_at', 'remind_at', 'priority', 'status',
                           'outcome', 'owner_id', 'team_id', 'lead_id', 'contact_id', 'company_id', 'deal_id', 'parent_task_id',
                           'recurrence']
    when 'note' then array['body', 'occurred_at', 'is_pinned', 'lead_id', 'contact_id', 'company_id', 'deal_id']
    when 'product' then array['name', 'description', 'sku', 'barcode', 'category_id', 'unit_id', 'kind', 'price_agorot',
                              'price_includes_vat', 'vat_kind', 'billing', 'duration_minutes', 'is_active', 'punch_entries',
                              'punch_validity_count', 'punch_validity_unit', 'punch_meeting_type_ids', 'external_id']
  end::text[]
$$;
revoke all on function app.api_write_fields(text) from public, anon, authenticated;

-- fields written only when the record is made (a later change = 422 unknown_field): a note's record
create or replace function app.api_create_only_fields(p_object text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_object
    when 'note' then array['lead_id', 'contact_id', 'company_id', 'deal_id']
    else array[]::text[]
  end::text[]
$$;
revoke all on function app.api_create_only_fields(text) from public, anon, authenticated;

-- what an upsert may match on, in the order it is chosen when match_on is not given (none = no upsert)
create or replace function app.api_match_fields(p_object text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_object
    when 'lead' then array['external_id', 'phone', 'email']
    when 'contact' then array['external_id', 'phone', 'email']
    when 'company' then array['external_id', 'tax_id']
    when 'deal' then array['external_id']
    when 'product' then array['external_id', 'sku']
    else array[]::text[]
  end::text[]
$$;
revoke all on function app.api_match_fields(text) from public, anon, authenticated;

-- what an answer holds
create or replace function app.api_read_fields(p_object text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_object
    when 'lead' then array['id', 'full_name', 'email', 'phone', 'phone_e164', 'company_name', 'job_title', 'status_id', 'source_id',
                           'campaign', 'message', 'budget_agorot', 'currency', 'owner_id', 'team_id', 'tag_ids', 'custom_fields',
                           'preferred_channel', 'preferred_locale', 'gender', 'requested_product_id', 'disqualify_reason',
                           'external_id', 'converted_at', 'converted_contact_id', 'last_contacted_at', 'created_at', 'updated_at']
    when 'contact' then array['id', 'first_name', 'last_name', 'full_name', 'email', 'phone', 'phone_e164', 'job_title',
                              'contact_type', 'company_id', 'source_id', 'type_id', 'address_line', 'city', 'birth_date', 'owner_id',
                              'team_id', 'tag_ids', 'custom_fields', 'preferred_channel', 'preferred_locale', 'gender',
                              'external_id', 'last_contacted_at', 'created_at', 'updated_at']
    when 'company' then array['id', 'name', 'tax_id', 'company_type', 'type_id', 'industry', 'size', 'website', 'email', 'phone',
                              'phone_e164', 'address_line', 'city', 'postal_code', 'country', 'parent_company_id', 'owner_id',
                              'team_id', 'tag_ids', 'custom_fields', 'billing_name', 'billing_address', 'shipping_address',
                              'billing_email', 'payment_terms', 'payment_days', 'price_list_id', 'external_id', 'created_at',
                              'updated_at']
    when 'deal' then array['id', 'name', 'amount_agorot', 'currency', 'pipeline_id', 'stage_id', 'status', 'probability',
                           'expected_close_date', 'stage_entered_at', 'closed_at', 'lost_reason', 'lost_reason_id', 'competitor',
                           'contact_id', 'company_id', 'source_id', 'owner_id', 'team_id', 'tag_ids', 'custom_fields',
                           'snoozed_until', 'billing_kind', 'recurring_amount_agorot', 'recurring_start_date', 'renewal_date',
                           'branch_id', 'external_id', 'created_at', 'updated_at']
    when 'task' then array['id', 'title', 'description', 'task_type', 'activity_type_id', 'due_at', 'remind_at', 'priority',
                           'status', 'completed_at', 'outcome', 'owner_id', 'team_id', 'lead_id', 'contact_id', 'company_id',
                           'deal_id', 'parent_task_id', 'recurrence', 'created_by', 'created_at', 'updated_at']
    when 'note' then array['id', 'body', 'occurred_at', 'is_pinned', 'is_private', 'lead_id', 'contact_id', 'company_id',
                           'deal_id', 'created_by', 'created_at', 'updated_at']
    when 'product' then array['id', 'name', 'description', 'sku', 'barcode', 'category_id', 'unit_id', 'kind', 'price_agorot',
                              'price_includes_vat', 'currency', 'vat_kind', 'billing', 'duration_minutes', 'is_active',
                              'archived_at', 'punch_entries', 'punch_validity_count', 'punch_validity_unit',
                              'punch_meeting_type_ids', 'external_id', 'created_at', 'updated_at']
  end::text[]
$$;
revoke all on function app.api_read_fields(text) from public, anon, authenticated;

-- the list filters: equality on these (email folded, phone by phone_e164, sku without case, ids as uuid, is_active boolean,
-- codes as text)
create or replace function app.api_filter_fields(p_object text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_object
    when 'lead' then array['owner_id', 'team_id', 'status_id', 'source_id', 'external_id', 'email', 'phone']
    when 'contact' then array['owner_id', 'team_id', 'company_id', 'source_id', 'type_id', 'external_id', 'email', 'phone']
    when 'company' then array['owner_id', 'team_id', 'type_id', 'parent_company_id', 'external_id', 'tax_id', 'email', 'phone']
    when 'deal' then array['owner_id', 'team_id', 'pipeline_id', 'stage_id', 'status', 'contact_id', 'company_id', 'source_id',
                           'external_id']
    when 'task' then array['owner_id', 'team_id', 'status', 'task_type', 'lead_id', 'contact_id', 'company_id', 'deal_id',
                           'parent_task_id']
    when 'note' then array['lead_id', 'contact_id', 'company_id', 'deal_id', 'created_by']
    when 'product' then array['category_id', 'unit_id', 'kind', 'is_active', 'external_id', 'sku']
  end::text[]
$$;
revoke all on function app.api_filter_fields(text) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The inner functions (021450's bodies, generalized): security definer OWNED BY authenticated, so they run exactly as the
-- member's own session. "Live" rows per table, a closed list inside each body (they may call nothing authenticated
-- cannot execute): leads, contacts, companies, deals, tasks = not in the bin; activities = type note; products = all
-- (archived included). Their arguments come only from app.api_call's fixed lists.
-- ----------------------------------------------------------------------------

-- a page of live records the member reads: equality filters, created/updated ranges, sort created_at|updated_at either way,
-- a cursor (base64url of {"s": sort, "k": sort value, "id": id}), at most 100
create or replace function app.api_as_list(p_org uuid, p_table text, p_params jsonb, p_read_cols text[], p_filters text[])
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_params  jsonb := coalesce(p_params, '{}'::jsonb);
  v_sort    text := coalesce(v_params ->> 'sort', '-created_at');
  v_col     text;
  v_desc    boolean;
  v_limit   integer;
  v_live    text;
  v_where   text := '';
  v_key     text;
  v_cursor  jsonb;
  v_ck      timestamptz;
  v_cid     uuid;
  v_sql     text;
  v_rows    jsonb := '[]'::jsonb;
  v_n       integer := 0;
  v_more    boolean := false;
  v_last_k  timestamptz;
  v_last_id uuid;
  r         record;
begin
  v_live := case p_table
    when 'leads' then ' and t.deleted_at is null' when 'contacts' then ' and t.deleted_at is null'
    when 'companies' then ' and t.deleted_at is null' when 'deals' then ' and t.deleted_at is null'
    when 'tasks' then ' and t.deleted_at is null' when 'activities' then ' and t.type = ''note''' when 'products' then '' end;
  if v_live is null then
    raise exception 'unknown table' using errcode = 'XX000';
  end if;
  if v_sort not in ('created_at', '-created_at', 'updated_at', '-updated_at') then
    raise exception 'unknown sort' using errcode = '22023', hint = 'api:invalid_sort';
  end if;
  v_desc := left(v_sort, 1) = '-';
  v_col := ltrim(v_sort, '-');
  v_limit := coalesce((v_params ->> 'limit')::integer, 50);
  if v_limit not between 1 and 100 then
    raise exception 'limit is 1 to 100' using errcode = '22023', hint = 'api:invalid_limit';
  end if;

  for v_key in select jsonb_object_keys(coalesce(v_params -> 'filters', '{}'::jsonb)) loop
    if not v_key = any(p_filters) then
      raise exception 'unknown filter' using errcode = '22023', hint = 'api:invalid_filter';
    end if;
    if v_key = 'email' then
      v_where := v_where || format(' and t.email = nullif(lower(btrim($2 -> %L ->> %L)), %L)', 'filters', v_key, '');
    elsif v_key = 'phone' then
      v_where := v_where || format(' and t.phone_e164 = app.normalize_phone($2 -> %L ->> %L)', 'filters', v_key);
    elsif v_key = 'sku' then
      v_where := v_where || format(' and lower(t.sku) = lower(btrim($2 -> %L ->> %L))', 'filters', v_key);
    elsif v_key = 'is_active' then
      v_where := v_where || format(' and t.is_active = ($2 -> %L ->> %L)::boolean', 'filters', v_key);
    elsif v_key = 'tax_id' then
      -- M1: the number in its stored form for the row's country
      v_where := v_where || format(' and t.tax_id = app.company_tax_id_norm($2 -> %L ->> %L, t.country)', 'filters', v_key);
    elsif v_key = 'external_id' then
      v_where := v_where || format(' and t.%I = ($2 -> %L ->> %L)', v_key, 'filters', v_key);
    elsif v_key in ('status', 'task_type', 'kind') then
      v_where := v_where || format(' and t.%I::text = ($2 -> %L ->> %L)', v_key, 'filters', v_key);
    else
      v_where := v_where || format(' and t.%I = ($2 -> %L ->> %L)::uuid', v_key, 'filters', v_key);
    end if;
  end loop;
  if v_params ? 'created_after' then v_where := v_where || ' and t.created_at > ($2 ->> ''created_after'')::timestamptz'; end if;
  if v_params ? 'created_before' then v_where := v_where || ' and t.created_at < ($2 ->> ''created_before'')::timestamptz'; end if;
  if v_params ? 'updated_after' then v_where := v_where || ' and t.updated_at > ($2 ->> ''updated_after'')::timestamptz'; end if;
  if v_params ? 'updated_before' then v_where := v_where || ' and t.updated_at < ($2 ->> ''updated_before'')::timestamptz'; end if;

  if nullif(v_params ->> 'cursor', '') is not null then
    begin
      v_cursor := convert_from(decode(rpad(translate(v_params ->> 'cursor', '-_', '+/'),
                                            ((char_length(v_params ->> 'cursor') + 3) / 4) * 4, '='), 'base64'), 'UTF8')::jsonb;
      v_ck := (v_cursor ->> 'k')::timestamptz;
      v_cid := (v_cursor ->> 'id')::uuid;
    exception when others then
      v_ck := null;
    end;
    if v_ck is null or v_cid is null or v_cursor ->> 's' is distinct from v_sort then
      raise exception 'the cursor is not valid' using errcode = '22023', hint = 'api:invalid_cursor';
    end if;
    v_where := v_where || format(' and (t.%I, t.id) %s ($4, $5)', v_col, case when v_desc then '<' else '>' end);
  end if;

  v_sql := format(
    'select t.id, t.%1$I as k, (select jsonb_object_agg(e.key, e.value) from jsonb_each(to_jsonb(t)) e where e.key = any($3)) as j
       from public.%2$I t
      where t.organization_id = $1%6$s%3$s
      order by t.%1$I %4$s, t.id %4$s
      limit %5$s',
    v_col, p_table, v_where, case when v_desc then 'desc' else 'asc' end, v_limit + 1, v_live);
  for r in execute v_sql using p_org, v_params, p_read_cols, v_ck, v_cid loop
    v_n := v_n + 1;
    if v_n > v_limit then
      v_more := true;
      exit;
    end if;
    v_rows := v_rows || jsonb_build_array(r.j);
    v_last_k := r.k;
    v_last_id := r.id;
  end loop;

  return jsonb_build_object(
    'data', v_rows,
    'has_more', v_more,
    'next_cursor', case when v_more then
      rtrim(translate(encode(convert_to(jsonb_build_object('s', v_sort, 'k', v_last_k, 'id', v_last_id)::text, 'UTF8'), 'base64'),
                      E'+/\n', '-_'), '=') end);
end;
$$;

-- one live record the member reads, or null
create or replace function app.api_as_get(p_org uuid, p_table text, p_id uuid, p_read_cols text[])
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_live text;
  v_row  jsonb;
begin
  v_live := case p_table
    when 'leads' then ' and t.deleted_at is null' when 'contacts' then ' and t.deleted_at is null'
    when 'companies' then ' and t.deleted_at is null' when 'deals' then ' and t.deleted_at is null'
    when 'tasks' then ' and t.deleted_at is null' when 'activities' then ' and t.type = ''note''' when 'products' then '' end;
  if v_live is null then
    raise exception 'unknown table' using errcode = 'XX000';
  end if;
  execute format(
    'select (select jsonb_object_agg(e.key, e.value) from jsonb_each(to_jsonb(t)) e where e.key = any($3))
       from public.%I t where t.organization_id = $1 and t.id = $2%s', p_table, v_live)
    into v_row using p_org, p_id, p_read_cols;
  return v_row;
end;
$$;

-- create | update | delete (to the recycle bin; a product is archived) | upsert, as the member. Answers {status, data,
-- result}. A record the member does not read = api:not_found; one they read but may not change = api:forbidden; RLS
-- refusals raise 42501. An upsert whose create loses a race on the same external_id (or a product's sku) matches again
-- once and updates (M2). The commit-time deferred checks of the rows it wrote are run before it returns (M3), so their
-- errors reach app.api_call's mapping; they are deferred again afterwards.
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
        perform pg_advisory_xact_lock(hashtextextended('api_company_tax_id:' || p_org::text || ':'
          || app.company_tax_id_norm(v_body ->> 'tax_id', coalesce(v_body ->> 'country', 'IL')), 0));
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
  alter function app.api_as_list(uuid, text, jsonb, text[], text[]) owner to authenticated;
  alter function app.api_as_get(uuid, text, uuid, text[]) owner to authenticated;
  alter function app.api_as_write(uuid, text, text, uuid, jsonb, text[], text) owner to authenticated;
  revoke create on schema app from authenticated;
end;
$$;
revoke all on function app.api_as_list(uuid, text, jsonb, text[], text[]) from public, anon, authenticated, service_role;
revoke all on function app.api_as_get(uuid, text, uuid, text[]) from public, anon, authenticated, service_role;
revoke all on function app.api_as_write(uuid, text, text, uuid, jsonb, text[], text) from public, anon, authenticated, service_role;
grant execute on function app.api_as_list(uuid, text, jsonb, text[], text[]) to postgres;
grant execute on function app.api_as_get(uuid, text, uuid, text[]) to postgres;
grant execute on function app.api_as_write(uuid, text, text, uuid, jsonb, text[], text) to postgres;

-- ----------------------------------------------------------------------------
-- H1: the catalogue check of the three inner functions, with the md5 of the bodies above (021450's body otherwise)
-- ----------------------------------------------------------------------------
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
             when 'api_as_write' then '3bd99c9729beb2a71033403e97749292'
           end)
$$;
revoke all on function app.api_inner_ok(regprocedure) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- One call (021450's body): the key, the body's fields (create-only fields, a note's one record, its body and no mention
-- tokens; the object's own upsert keys), the idempotency key, then the work as the member. An approval refusal answers
-- 403 approval_required with its hint; a note is never deleted here (405).
-- ----------------------------------------------------------------------------
create or replace function app.api_call(
  p_token_sha256 text, p_object text, p_action text, p_id uuid, p_body jsonb, p_idem text
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_write      boolean := p_action in ('create', 'update', 'delete', 'upsert');
  v_take       jsonb;
  v_org        uuid;
  v_user       uuid;
  v_key        uuid;
  v_table      text := app.api_table(p_object);
  v_body       jsonb := p_body;
  v_match      text;
  v_keys       text[] := app.api_match_fields(p_object);
  v_bad        text;
  v_hash       text;
  v_idem       record;
  v_replay     boolean := false;
  v_kept       jsonb;
  v_kept_at    smallint;
  v_out        jsonb;
  v_inner      jsonb;
  v_claims     text;
  v_sub        text;
  v_lock       text;
  v_state      text;
  v_hint       text;
  v_constraint text;
  v_id         uuid;
  v_fn         regprocedure;
  v_stamp      text;
begin
  if p_action is null or p_action not in ('list', 'get', 'create', 'update', 'delete', 'upsert') then
    return app.api_error(400, 'invalid_request', 'Unknown action.');
  end if;
  v_take := app.api_key_check(p_token_sha256, p_object, v_write);
  if not (v_take ->> 'ok')::boolean then
    return v_take -> 'answer';
  end if;
  v_org := (v_take ->> 'org')::uuid;
  v_user := (v_take ->> 'user')::uuid;
  v_key := (v_take ->> 'key')::uuid;

  -- what the object offers: no upsert without match keys; a note is deleted only in the app
  if p_action = 'upsert' and coalesce(cardinality(v_keys), 0) = 0 then
    return app.api_error(405, 'method_not_allowed', 'This object has no upsert.');
  end if;
  if p_action = 'delete' and p_object = 'note' then
    return app.api_error(405, 'method_not_allowed', 'Notes are not deleted through the API.');
  end if;

  -- the request's own shape
  if p_action in ('get', 'update', 'delete') and p_id is null then
    return app.api_error(404, 'not_found', 'Not found.');
  end if;
  if p_action in ('create', 'update', 'upsert') then
    if v_body is null or jsonb_typeof(v_body) <> 'object' then
      return app.api_error(400, 'invalid_body', 'The body must be a JSON object.');
    end if;
    if p_action = 'upsert' then
      v_match := coalesce(v_body ->> 'match_on',
                          (select k from unnest(v_keys) with ordinality u(k, n) where v_body ? k order by n limit 1));
      v_body := v_body - 'match_on';
      if v_match is null or not v_match = any(v_keys) or nullif(btrim(v_body ->> v_match), '') is null then
        return app.api_error(422, 'match_missing', 'An upsert needs one of these to match on: ' || array_to_string(v_keys, ', ') || '.');
      end if;
    end if;
    select k into v_bad from jsonb_object_keys(v_body) k where not k = any(app.api_write_fields(p_object)) order by k limit 1;
    if v_bad is not null then
      return app.api_error(422, 'unknown_field', 'A field is unknown or cannot be written: ' || left(v_bad, 64));
    end if;
    if p_action = 'update' then
      select k into v_bad from jsonb_object_keys(v_body) k where k = any(app.api_create_only_fields(p_object)) order by k limit 1;
      if v_bad is not null then
        return app.api_error(422, 'unknown_field', 'A field is set only when the record is made: ' || left(v_bad, 64));
      end if;
    end if;
    if v_body ? 'custom_fields' and jsonb_typeof(v_body -> 'custom_fields') not in ('object') then
      return app.api_error(422, 'invalid_value', 'custom_fields must be an object.');
    end if;
    if v_body ? 'tag_ids' and jsonb_typeof(v_body -> 'tag_ids') not in ('array', 'null') then
      return app.api_error(422, 'invalid_value', 'tag_ids must be an array.');
    end if;
    if p_object = 'note' then
      if p_action = 'create'
         and (select count(*) from unnest(array['lead_id', 'contact_id', 'company_id', 'deal_id']) k
               where jsonb_typeof(v_body -> k) is distinct from 'null' and v_body ? k) <> 1 then
        return app.api_error(422, 'invalid_value', 'A note belongs to exactly one of lead_id, contact_id, company_id, deal_id.');
      end if;
      if (p_action = 'create' or v_body ? 'body')
         and (jsonb_typeof(v_body -> 'body') is distinct from 'string' or nullif(btrim(v_body ->> 'body'), '') is null) then
        return app.api_error(422, 'invalid_value', 'A note needs a body.');
      end if;
      -- REC-02: a mention notifies a colleague; an outside system never does that in the member's name
      if v_body ? 'body' and cardinality(app.mention_ids(v_body ->> 'body')) > 0 then
        return app.api_error(422, 'mention_not_allowed', 'A note from the API may not mention people.');
      end if;
    end if;
  end if;
  -- the lead's choice (DECISIONS, 7 December 2026): with the leads module off no lead is created (as a leads import,
  -- LEAD-08); reads, changes and the bin keep working
  if p_object = 'lead' and p_action in ('create', 'upsert') and not app.org_leads_enabled(v_org) then
    return app.api_error(403, 'module_off', 'The business has switched leads off.');
  end if;
  -- the lead's choice (DECISIONS, 7 December 2026, question 4 of the second slice): with the companies module off no
  -- company is created (as leads above); reads, changes and the bin keep working
  if p_object = 'company' and p_action in ('create', 'upsert')
     and exists (select 1 from public.org_modules m where m.organization_id = v_org and not m.companies_enabled) then
    return app.api_error(403, 'module_off', 'The business has switched companies off.');
  end if;

  -- Idempotency-Key (writes): one answer per key and request for 24 hours. M4: only the outcome is kept (the record's id
  -- and the result, or the error body, which holds no personal data); a replay reads the record again as the member.
  if v_write and p_idem is not null then
    if p_idem !~ '^[!-~]{1,255}$' then
      return app.api_error(400, 'invalid_idempotency_key', 'Idempotency-Key is 1 to 255 printable ASCII characters.');
    end if;
    v_hash := encode(sha256(convert_to(jsonb_build_array(p_action, p_object, p_id, p_body)::text, 'UTF8')), 'hex');
    insert into app.api_idempotency (api_key_id, idem_key, organization_id, request_sha256)
    values (v_key, p_idem, v_org, v_hash)
    on conflict (api_key_id, idem_key) do nothing;
    select * into v_idem from app.api_idempotency i where i.api_key_id = v_key and i.idem_key = p_idem for update;
    if v_idem.created_at > now() - interval '24 hours' and v_idem.status is not null then
      if v_idem.request_sha256 <> v_hash then
        return app.api_error(409, 'idempotency_mismatch', 'This Idempotency-Key was used with a different request.');
      end if;
      v_replay := true;
      v_kept := v_idem.response;
      v_kept_at := v_idem.status;
    elsif v_idem.created_at <= now() - interval '24 hours' or v_idem.request_sha256 <> v_hash then
      -- an expired row (or one never answered) is taken over in place
      update app.api_idempotency i set request_sha256 = v_hash, status = null, response = null, created_at = now()
       where i.api_key_id = v_key and i.idem_key = p_idem;
    end if;
  end if;

  -- the work, as the member; lock waits are bounded (L5: a statement timeout cannot be armed from inside a running call)
  v_claims := current_setting('request.jwt.claims', true);
  v_sub := current_setting('request.jwt.claim.sub', true);
  v_lock := current_setting('lock_timeout', true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', v_user, 'role', 'authenticated', 'aal', 'aal2', 'crm_api_key', v_key)::text, true);
  perform set_config('request.jwt.claim.sub', v_user::text, true);
  perform set_config('lock_timeout', '3000', true);
  -- D1: the inner function this call runs, checked (app.api_inner_stamp: its catalogue row passes app.api_inner_ok, and
  -- that row's xmin) before the call and again after it; a function changed in between raises, so the whole work rolls
  -- back and its answer is discarded
  v_fn := case when v_replay or p_action = 'get' then 'app.api_as_get(uuid, text, uuid, text[])'::regprocedure
               when p_action = 'list' then 'app.api_as_list(uuid, text, jsonb, text[], text[])'::regprocedure
               else 'app.api_as_write(uuid, text, text, uuid, jsonb, text[], text)'::regprocedure end;
  v_stamp := app.api_inner_stamp(v_fn);
  begin
    if app.membership_role(v_org) is null then
      v_out := app.api_error(403, 'forbidden', 'The key''s member has no access to the business now.');
    elsif v_replay and v_kept ? 'error' then
      v_out := jsonb_build_object('status', v_kept_at, 'body', v_kept);
    elsif v_replay then
      v_id := (v_kept ->> 'id')::uuid;
      if v_kept ->> 'result' = 'deleted' then
        v_inner := jsonb_build_object('id', v_id, 'in_recycle_bin', true);
      elsif v_stamp is null then
        v_out := app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'inner_changed');
      else
        v_inner := coalesce(app.api_as_get(v_org, v_table, v_id, app.api_read_fields(p_object)), jsonb_build_object('id', v_id));
      end if;
      if v_out is null then
        v_out := jsonb_build_object('status', v_kept_at,
                                    'body', jsonb_build_object('data', v_inner, 'result', v_kept ->> 'result'));
      end if;
    elsif p_action = 'list' then
      if v_stamp is null then
        v_out := app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'inner_changed');
      else
        v_inner := app.api_as_list(v_org, v_table, p_body, app.api_read_fields(p_object), app.api_filter_fields(p_object));
        v_out := jsonb_build_object('status', 200, 'body', v_inner);
      end if;
    elsif p_action = 'get' then
      if v_stamp is null then
        v_out := app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'inner_changed');
      else
        v_inner := app.api_as_get(v_org, v_table, p_id, app.api_read_fields(p_object));
        v_out := case when v_inner is null then app.api_error(404, 'not_found', 'Not found.')
                      else jsonb_build_object('status', 200, 'body', jsonb_build_object('data', v_inner)) end;
      end if;
    else
      if v_stamp is null then
        v_out := app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'inner_changed');
      else
        v_inner := app.api_as_write(v_org, v_table, p_action, p_id, v_body, app.api_read_fields(p_object), v_match);
        v_out := jsonb_build_object('status', (v_inner ->> 'status')::integer,
                                    'body', jsonb_build_object('data', v_inner -> 'data', 'result', v_inner ->> 'result'));
      end if;
    end if;
    if v_stamp is not null and app.api_inner_stamp(v_fn) is distinct from v_stamp then
      raise exception 'an inner API function changed during the call' using errcode = 'P0001', hint = 'api:inner_changed';
    end if;
  exception
    when query_canceled then
      v_out := app.api_error(503, 'timeout', 'The request took too long. Try again.', null, jsonb_build_object('Retry-After', '5'));
    when others then
      get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_constraint = constraint_name;
      v_hint := nullif(v_hint, '');
      v_out := case
        when v_hint = 'api:inner_changed' then
          app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'inner_changed')
        when v_hint = 'api:not_found' then app.api_error(404, 'not_found', 'Not found.')
        when v_hint = 'api:forbidden' or v_state = '42501' then
          app.api_error(403, 'forbidden', 'The key''s member may not do this.', nullif(v_hint, 'api:forbidden'))
        -- APR: an approval the change needs (deals_sync_stage_won_approval and the like); asked for in the app, never here
        when v_hint like 'approval:%' then
          app.api_error(403, 'approval_required', 'The change needs an approval; ask for it in the app.', v_hint)
        when v_hint = 'api:ambiguous_match' then app.api_error(409, 'ambiguous_match', 'More than one record matches.')
        when v_hint in ('api:invalid_sort', 'api:invalid_limit', 'api:invalid_filter', 'api:invalid_cursor') then
          app.api_error(400, substr(v_hint, 5), 'The request is not valid.')
        when v_state in ('55P03', '40P01', '40001') then
          app.api_error(503, 'timeout', 'The request took too long. Try again.', null, jsonb_build_object('Retry-After', '5'))
        -- L3: a clash of external_id says nothing about the other record
        when v_state = '23505' and v_constraint in ('leads_external_id_key', 'contacts_external_id_key', 'companies_external_id_key',
                                                     'deals_external_id_key', 'products_external_id_key') then
          app.api_error(409, 'conflict', 'A value must be unique.')
        when v_state = '23505' then app.api_error(409, 'conflict', 'A value must be unique.', v_hint)
        when v_hint like 'limit:%' then app.api_error(403, 'plan_limit', 'A limit of the business''s plan was reached.', v_hint)
        when v_hint like 'feature:%' then app.api_error(403, 'feature_off', 'The business''s plan does not include this.', v_hint)
        when v_state = 'P0001' or (v_state = '22023' and v_hint is not null) then
          app.api_error(422, 'rule_violation', 'A rule of the business refused the change.', v_hint)
        when v_state like '22%' or v_state like '23%' or v_state in ('42804') then
          app.api_error(422, 'invalid_value', 'A value is not valid.')
        else app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'sqlstate_' || coalesce(v_state, 'none'))
      end;
  end;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  perform set_config('lock_timeout', coalesce(v_lock, '0'), true);

  if v_write and p_idem is not null and not v_replay then
    -- only the outcome: the id and result, or an error body; an internal error is not kept (the key may be tried again)
    update app.api_idempotency i
       set status = case when (v_out ->> 'status')::integer < 500 then (v_out ->> 'status')::smallint end,
           response = case
             when (v_out ->> 'status')::integer >= 500 then null
             when v_out -> 'body' ? 'error' then v_out -> 'body'
             else jsonb_build_object('id', v_out -> 'body' -> 'data' ->> 'id', 'result', v_out -> 'body' ->> 'result') end
     where i.api_key_id = v_key and i.idem_key = p_idem;
  end if;
  v_out := v_out || jsonb_build_object('headers', coalesce(v_out -> 'headers', '{}'::jsonb)
                                     || case when v_replay then jsonb_build_object('Idempotent-Replayed', 'true') else '{}'::jsonb end);
  return v_out;
end;
$$;
revoke all on function app.api_call(text, text, text, uuid, jsonb, text) from public, anon, authenticated;

notify pgrst, 'reload schema';
