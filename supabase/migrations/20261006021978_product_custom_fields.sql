-- =============================================================================
-- PRD-01 / PRD-02 follow-up (spec 4.2 "שדות מותאמים: כמו בכל אובייקט"): custom fields on products
-- =============================================================================
-- * field_definitions.object_type takes 'product' (the check is replaced not valid here and validated in
--   20261006021980_product_custom_fields_validate, RVW-136).
-- * Who defines product fields: owners and admins, as every other custom field (field_definitions' policies are
--   unchanged: app.is_admin + a writable business). Who fills them: whoever writes the product (products_insert /
--   products_update: app.can_edit_catalog, PRD-06 / PRM-01 edit_catalog), through the new column grants.
-- * A product field is of a plain type only (trigger field_definitions_aa_product_check, definer, no grants, outsider
--   guard first): never user, record_link, file or a computed type (formula, rollup, autonumber), never unique
--   (app.custom_unique_values knows the four record tables only) and never conditional (FLD-09 reads record built-ins);
--   a field never moves to or from products (hint custom_field:type_locked). Hints custom_field:product_type,
--   custom_field:product_unique, custom_field:product_condition.
-- * products.custom_fields jsonb (an object; its check added not valid, validated in the validate file) with the same
--   rules as every record: products_cf_defaults (the active fields' defaults on a person's insert; a default that no
--   longer fits is skipped silently, there is no timeline to note it on), products_cf_merge ({"$merge": …},
--   app.merge_custom_fields), products_custom_fields_check (app.check_custom_fields('product'): unknown keys, read-only,
--   app.custom_value_ok) and products_cf_defined_recheck (a value written while its field was being deleted).
-- * app.custom_field_uses (021194's body): counts a product field's values, so a field in use is not deleted.
-- Every statement is safe to run twice. No statement starts with drop; nothing is deleted.

alter table public.field_definitions drop constraint if exists field_definitions_object_type_check;
alter table public.field_definitions add constraint field_definitions_object_type_check
  check (object_type in ('lead', 'contact', 'company', 'deal', 'product')) not valid;

create or replace function app.field_definitions_product_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- RVW-23: an outsider gets RLS's plain 42501 and learns nothing about another business
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.object_type is distinct from old.object_type
     and 'product' in (new.object_type, old.object_type) then
    raise exception 'the record type of this field cannot change' using errcode = 'P0001', hint = 'custom_field:type_locked';
  end if;
  if new.object_type <> 'product' then
    return new;
  end if;
  if new.field_type in ('user', 'record_link', 'file', 'formula', 'rollup', 'autonumber') then
    raise exception 'a product field cannot be of this type' using errcode = 'P0001', hint = 'custom_field:product_type';
  end if;
  if new.is_unique then
    raise exception 'a product field cannot be unique' using errcode = 'P0001', hint = 'custom_field:product_unique';
  end if;
  if new.condition is not null and jsonb_typeof(new.condition) <> 'null' then
    raise exception 'a product field has no condition' using errcode = 'P0001', hint = 'custom_field:product_condition';
  end if;
  return new;
end;
$$;
revoke all on function app.field_definitions_product_check() from public, anon, authenticated;

-- "aa": before the other checks of field_definitions (computed, condition, settings), so a product field is judged first
create or replace trigger field_definitions_aa_product_check before insert or update on public.field_definitions
  for each row execute function app.field_definitions_product_check();

alter table public.products add column if not exists custom_fields jsonb not null default '{}'::jsonb;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'products_custom_fields_object') then
    alter table public.products add constraint products_custom_fields_object
      check (jsonb_typeof(custom_fields) = 'object') not valid;
  end if;
end;
$$;
grant insert (custom_fields), update (custom_fields) on public.products to authenticated;

-- A person's new product gets the defaults of the active product fields (app.custom_field_defaults_apply, invoker: the
-- person reads their business's fields). Server inserts are left as they are (none write product fields).
create or replace function app.product_custom_field_defaults() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  new.custom_fields := (app.custom_field_defaults_apply(new.organization_id, 'product', new.custom_fields)).p_result;
  return new;
end;
$$;
revoke all on function app.product_custom_field_defaults() from public, anon, authenticated;

-- "cf_defaults" < "cf_merge" < "custom_fields_check": the check sees the defaults and the merged object
create or replace trigger products_cf_defaults before insert on public.products
  for each row execute function app.product_custom_field_defaults();
create or replace trigger products_cf_merge before update of custom_fields on public.products
  for each row execute function app.merge_custom_fields();
create or replace trigger products_custom_fields_check before insert or update of custom_fields on public.products
  for each row execute function app.check_custom_fields('product');
create or replace trigger products_cf_defined_recheck after insert or update of custom_fields on public.products
  for each row execute function app.custom_fields_defined_recheck('product');

-- app.custom_field_uses: 021194's body plus the product branches (the guard's list and the values)
create or replace function app.custom_field_uses(p_org uuid, p_object text, p_field uuid default null)
returns table (field_id uuid, reason text, uses bigint)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  -- an outsider learns nothing; a server call (no session) is the guard trigger's own path
  if auth.uid() is not null and not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_object is null or p_object not in ('lead', 'contact', 'company', 'deal', 'product') then
    return;
  end if;
  return query
  with f as (
    select d.id, d.key, '(^|[^a-z0-9_])cf:' || d.key || '([^a-z0-9_]|$)' as pat
      from public.field_definitions d
     where d.organization_id = p_org and d.object_type = p_object and (p_field is null or d.id = p_field)
  ),
  vals as (
    -- one field (the guard): its key only
    select f.key, count(*) as n
      from f join public.leads r on r.organization_id = p_org and r.custom_fields ? f.key
     where p_field is not null and p_object = 'lead' and not app.custom_value_empty(r.custom_fields -> f.key)
     group by f.key
    union all
    select f.key, count(*)
      from f join public.contacts r on r.organization_id = p_org and r.custom_fields ? f.key
     where p_field is not null and p_object = 'contact' and not app.custom_value_empty(r.custom_fields -> f.key)
     group by f.key
    union all
    select f.key, count(*)
      from f join public.companies r on r.organization_id = p_org and r.custom_fields ? f.key
     where p_field is not null and p_object = 'company' and not app.custom_value_empty(r.custom_fields -> f.key)
     group by f.key
    union all
    select f.key, count(*)
      from f join public.deals r on r.organization_id = p_org and r.custom_fields ? f.key
     where p_field is not null and p_object = 'deal' and not app.custom_value_empty(r.custom_fields -> f.key)
     group by f.key
    union all
    -- PRD-01 follow-up: a product's values (archived products included)
    select f.key, count(*)
      from f join public.products r on r.organization_id = p_org and r.custom_fields ? f.key
     where p_field is not null and p_object = 'product' and not app.custom_value_empty(r.custom_fields -> f.key)
     group by f.key
    union all
    -- every field of the record type (the page): each record's values expanded once
    select e.key, count(*)
      from public.leads r cross join lateral jsonb_each(r.custom_fields) e
     where p_field is null and p_object = 'lead' and r.organization_id = p_org and not app.custom_value_empty(e.value)
     group by e.key
    union all
    select e.key, count(*)
      from public.contacts r cross join lateral jsonb_each(r.custom_fields) e
     where p_field is null and p_object = 'contact' and r.organization_id = p_org and not app.custom_value_empty(e.value)
     group by e.key
    union all
    select e.key, count(*)
      from public.companies r cross join lateral jsonb_each(r.custom_fields) e
     where p_field is null and p_object = 'company' and r.organization_id = p_org and not app.custom_value_empty(e.value)
     group by e.key
    union all
    select e.key, count(*)
      from public.deals r cross join lateral jsonb_each(r.custom_fields) e
     where p_field is null and p_object = 'deal' and r.organization_id = p_org and not app.custom_value_empty(e.value)
     group by e.key
    union all
    select e.key, count(*)
      from public.products r cross join lateral jsonb_each(r.custom_fields) e
     where p_field is null and p_object = 'product' and r.organization_id = p_org and not app.custom_value_empty(e.value)
     group by e.key
  ),
  uses as (
    select f.id, 'values'::text as reason, v.n
      from f join vals v on v.key = f.key
    union all
    select f.id, 'values', (select count(*) from app.custom_unique_values u where u.field_id = f.id and u.norm_value is not null)
      from f
    union all
    select f.id, 'files', (
      select count(*) from public.files x
       where x.organization_id = p_org and x.custom_field_key = f.key
         and (x.unconfirmed_since is not null or app.field_file_in_use(p_org, x.id))
         and case p_object when 'lead' then x.lead_id is not null when 'contact' then x.contact_id is not null
                           when 'company' then x.company_id is not null when 'deal' then x.deal_id is not null else false end)
      from f
    union all
    select f.id, 'condition', (
      select count(*) from public.field_definitions o
       where o.organization_id = p_org and o.object_type = p_object and o.id <> f.id
         and o.condition is not null
         and (o.condition ->> 'field' in (f.key, 'cf:' || f.key) or o.condition -> 'or' ->> 'field' in (f.key, 'cf:' || f.key)))
      from f
    union all
    select f.id, 'lead_score', (
      select count(*) from public.lead_score_rules s
       where s.organization_id = p_org and s.field = 'cf:' || f.key)
      from f where p_object = 'lead'
    union all
    select f.id, 'automation', (
      select count(*) from public.automations a
       where a.organization_id = p_org
         and (a.trigger_config::text ~ f.pat or a.conditions::text ~ f.pat or a.actions::text ~ f.pat))
      from f
    union all
    select f.id, 'conversion', (
      select count(*) from public.conversion_field_maps m
       where m.organization_id = p_org
         and m.lead_field_id = f.id and m.mode = 'field')
      from f
    union all
    select f.id, 'form', (
      select count(*) from public.forms x
       where x.organization_id = p_org and to_jsonb(x)::text ~ f.pat)
      from f where p_object = 'lead'
    union all
    select f.id, 'card_layout', (
      select count(*) from public.card_layouts x
       where x.organization_id = p_org and x.object_type = p_object and to_jsonb(x)::text ~ f.pat)
      from f
    union all
    select f.id, 'completeness', (
      select count(*) from public.completeness_settings x
       where x.organization_id = p_org and x.object_type = p_object and to_jsonb(x)::text ~ f.pat)
      from f
    union all
    select f.id, 'saved_view', (
      select count(*) from public.saved_views x
       where x.organization_id = p_org and x.object_type = p_object and x.scope <> 'private'
         and to_jsonb(x)::text ~ f.pat)
      from f
    union all
    select f.id, 'segment', (
      select count(*) from public.segments x
       where x.organization_id = p_org and x.object_type = p_object and to_jsonb(x)::text ~ f.pat)
      from f where p_object in ('lead', 'contact')
    union all
    select f.id, 'routing_rule', (
      select count(*) from public.lead_routing_rules x
       where x.organization_id = p_org and x.field_key = f.key)
      from f where p_object = 'lead'
  )
  select u.id, u.reason, sum(u.n)::bigint
    from uses u
   where u.n > 0
   group by u.id, u.reason;
end;
$$;

revoke all on function app.custom_field_uses(uuid, text, uuid) from public, anon;
-- the guard trigger (021194) is security invoker (it tells a person's delete by current_user), so a person runs it
grant execute on function app.custom_field_uses(uuid, text, uuid) to authenticated;
