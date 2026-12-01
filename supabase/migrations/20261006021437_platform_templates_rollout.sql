-- =============================================================================
-- ADM-06: industry templates and automation templates managed from the platform panel, without a code deploy,
-- and capability flags rolled out to a percentage of businesses
-- =============================================================================
-- SPEC-ADDITIONS chapter 15 (wave 4): "ניהול תבניות ענף ותבניות אוטומציה בלי פריסת קוד, ודגלי יכולת לאחוז מהארגונים".
-- VRT-01: "מגל 4 הערכות מנוהלות מפאנל הניהול (ADM-06)".
--
-- Industry templates and kits (FLD-05, VRT-01)
--   app.industry_template_keys      one row per key: kind template|kit (fixed), position in the business's list
--   app.industry_template_versions  every version of a key, never changed (trigger); the current version is the highest.
--                                   body = the template json (kind template) or the kit json (kind kit); products = the
--                                   FLD-05 sample products (template only; null for a kit, whose products are in its body)
--   app.industry_template_applications  which version each apply call gave a business (complete or cut by a limit)
--   Version 1 of every key is the code's copy (app.industry_template / app.industry_kit / app.industry_template_products
--   as 021252 left them), inserted here; tests/db/65 keeps proving it equals the TypeScript copy until that is retired.
--   Those three functions now read the CURRENT stored version (definer, stable, still no grants), and
--   public.apply_industry_template (same signature, every FLD-05 / VRT-01 behaviour of 021252) reads the current version
--   once at its start and records the version it applied. A business keeps what it got: apply only ever adds, and a
--   new version changes nothing already added.
-- Automation templates (the "ready-made rules" of the automations page, src/features/automations/templates.ts)
--   app.automation_template_keys / app.automation_template_versions: title, description, the text shown when a
--   placeholder cannot be filled (missing), and the rule in the builder's form, with two placeholders only:
--   trigger_to = {"status_name": <name>} and a create_deal step's pipeline_id = {"pipeline": "first_open"}. The app fills
--   them from the business's own lists and saves through the person's ordinary path (every check of a person's save).
--   Version 1 equals the code's TEMPLATES (tests/db/443 compares them).
-- An automation template's rule is checked against the builder's own rules (ruleSchema, toDbRule) in the app, before
--   the save; the database cannot run them, and checks only its shape, size and keys and the converted rule.
-- Validation: a save is refused (answer {problem: <part>}, nothing saved) unless it passes the rules of the tables and
--   engine the content lands in: app.industry_template_problem (stages, statuses, sources, fields, automations through
--   app.automation_actions_ok, products, meeting types, message templates through app.message_unknown_field and
--   app.template_variant_problem, WhatsApp templates, the form through app.form_fields_ok, views) and
--   app.automation_template_problem (the converted rule through app.automation_actions_ok / automation_conditions_ok and
--   the automations table's own limits; the app converts with the builder's rules first).
-- Rollout flags
--   app.rollout_flags: key, description, percent 0..100, enabled (off = off for everyone, allow list included), allow and
--   deny lists of business ids. app.rollout_on(org, key): deny wins, then allow, then a stable bucket 0..99 of
--   md5(key || ':' || org) below percent: the same business stays in or out across calls, and raising the percent only
--   adds businesses. It never replaces a plan key (plans.features); it gates only a feature marked as rolling out.
--   public.rollout_flags_for(org): the keys on for that business, to its members only (else an empty list).
-- A kit's message templates are marked with the kit's version: wording_version 'kit-v<version>' (021252 wrote
--   'kit-draft-1'; a person's edit still clears it, the 021196 trigger).
-- Platform functions (app.require_platform, aal2): every platform role reads; only the platform owner writes, each
--   write logged in app.platform_log. Every statement is safe to run twice. No drop statement, no row removal.

-- ----------------------------------------------------------------------------
-- Industry templates: keys, versions, applications
-- ----------------------------------------------------------------------------
create table if not exists app.industry_template_keys (
  key         text primary key
              constraint industry_template_keys_key_check check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  kind        text not null
              constraint industry_template_keys_kind_check check (kind in ('template', 'kit')),
  position    integer not null default 0,
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);
alter table app.industry_template_keys enable row level security;
revoke all on app.industry_template_keys from public, anon, authenticated;

create table if not exists app.industry_template_versions (
  key         text not null references app.industry_template_keys (key),
  version     integer not null constraint industry_template_versions_version_check check (version >= 1),
  body        jsonb not null constraint industry_template_versions_body_check check (jsonb_typeof(body) = 'object'),
  products    jsonb constraint industry_template_versions_products_check check (products is null or jsonb_typeof(products) = 'array'),
  note        text constraint industry_template_versions_note_check check (note is null or char_length(note) between 1 and 300),
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  primary key (key, version)
);
alter table app.industry_template_versions enable row level security;
revoke all on app.industry_template_versions from public, anon, authenticated;

create table if not exists app.industry_template_applications (
  id              bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  key             text not null,
  version         integer,
  applied_by      uuid references auth.users (id) on delete set null,
  complete        boolean not null,
  applied_at      timestamptz not null default now()
);
create index if not exists industry_template_applications_org_idx on app.industry_template_applications (organization_id);
create index if not exists industry_template_applications_key_idx on app.industry_template_applications (key, version);
alter table app.industry_template_applications enable row level security;
revoke all on app.industry_template_applications from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Automation templates: keys and versions
-- ----------------------------------------------------------------------------
create table if not exists app.automation_template_keys (
  key         text primary key
              constraint automation_template_keys_key_check check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  position    integer not null default 0,
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);
alter table app.automation_template_keys enable row level security;
revoke all on app.automation_template_keys from public, anon, authenticated;

create table if not exists app.automation_template_versions (
  key         text not null references app.automation_template_keys (key),
  version     integer not null constraint automation_template_versions_version_check check (version >= 1),
  title       text not null constraint automation_template_versions_title_check check (char_length(btrim(title)) between 1 and 80),
  description text not null constraint automation_template_versions_description_check check (char_length(btrim(description)) between 1 and 600),
  missing     text constraint automation_template_versions_missing_check check (missing is null or char_length(btrim(missing)) between 1 and 300),
  rule        jsonb not null constraint automation_template_versions_rule_check check (jsonb_typeof(rule) = 'object'),
  note        text constraint automation_template_versions_note_check check (note is null or char_length(note) between 1 and 300),
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  primary key (key, version)
);
alter table app.automation_template_versions enable row level security;
revoke all on app.automation_template_versions from public, anon, authenticated;

-- a version is never changed or removed (a change is a new version). The one update let through is the foreign key's
-- own "set null" of created_by when the saver's account is deleted (every other column unchanged). These are platform
-- tables with no business, so no cascade from a business reaches them: a delete or a truncate is always refused.
create or replace function app.template_versions_frozen() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.created_by is not null and new.created_by is null
     and (to_jsonb(new) - 'created_by') = (to_jsonb(old) - 'created_by') then
    return new;
  end if;
  raise exception 'a template version is never changed or removed; save a new version' using errcode = '22023', hint = 'platform_template:frozen';
end;
$$;
revoke all on function app.template_versions_frozen() from public, anon, authenticated;

create or replace trigger industry_template_versions_frozen
  before update or delete on app.industry_template_versions
  for each row execute function app.template_versions_frozen();
create or replace trigger automation_template_versions_frozen
  before update or delete on app.automation_template_versions
  for each row execute function app.template_versions_frozen();
create or replace trigger industry_template_versions_no_truncate
  before truncate on app.industry_template_versions
  for each statement execute function app.template_versions_frozen();
create or replace trigger automation_template_versions_no_truncate
  before truncate on app.automation_template_versions
  for each statement execute function app.template_versions_frozen();

-- ----------------------------------------------------------------------------
-- Seed: version 1 of every industry template and kit is the code's copy, read from the 021252 functions before they
-- are redefined below (on a second run they already read the table, and nothing is inserted twice)
-- ----------------------------------------------------------------------------
insert into app.industry_template_keys (key, kind, position)
values ('clinic', 'kit', 0), ('studio', 'kit', 1),
       ('services', 'template', 2), ('real_estate', 'template', 3), ('insurance_finance', 'template', 4),
       ('construction', 'template', 5), ('retail', 'template', 6), ('health', 'template', 7),
       ('education', 'template', 8), ('marketing', 'template', 9), ('technology', 'template', 10),
       ('tourism_events', 'template', 11), ('nonprofit', 'template', 12), ('other', 'template', 13)
on conflict (key) do nothing;

insert into app.industry_template_versions (key, version, body, products, note)
select k.key, 1,
       case k.kind when 'kit' then app.industry_kit(k.key) else app.industry_template(k.key) end,
       case k.kind when 'kit' then null else app.industry_template_products(k.key) end,
       'הגרסה הראשונה, מהקוד'
  from app.industry_template_keys k
 where not exists (select 1 from app.industry_template_versions v where v.key = k.key)
   and case k.kind when 'kit' then app.industry_kit(k.key) else app.industry_template(k.key) end is not null;

-- ----------------------------------------------------------------------------
-- The three readers, now of the current stored version (definer: app tables; still no grants)
-- ----------------------------------------------------------------------------
create or replace function app.industry_template(p_industry text) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select v.body
    from app.industry_template_keys k
    join lateral (select x.body from app.industry_template_versions x where x.key = k.key order by x.version desc limit 1) v on true
   where k.key = p_industry and k.kind = 'template'
$$;
revoke all on function app.industry_template(text) from public, anon, authenticated;

create or replace function app.industry_kit(p_industry text) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select v.body
    from app.industry_template_keys k
    join lateral (select x.body from app.industry_template_versions x where x.key = k.key order by x.version desc limit 1) v on true
   where k.key = p_industry and k.kind = 'kit'
$$;
revoke all on function app.industry_kit(text) from public, anon, authenticated;

create or replace function app.industry_template_products(p_industry text) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select v.products
    from app.industry_template_keys k
    join lateral (select x.products from app.industry_template_versions x where x.key = k.key order by x.version desc limit 1) v on true
   where k.key = p_industry and k.kind = 'template'
$$;
revoke all on function app.industry_template_products(text) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Validation of an industry template or kit: null = fine, else the part that is wrong
-- (the limits are the tables' own: field_definitions, stages, lead_statuses, lead_sources, automations, products,
-- meeting_types, message_templates, whatsapp_templates, forms, saved_views)
-- ----------------------------------------------------------------------------
-- a trimmed string of 1..max characters with no control characters
create or replace function app.template_text_ok(p jsonb, p_max integer) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(jsonb_typeof(p) = 'string'
     and char_length(p #>> '{}') between 1 and p_max
     and (p #>> '{}') = btrim(p #>> '{}')
     and (p #>> '{}') !~ '[[:cntrl:]]', false)
$$;
revoke all on function app.template_text_ok(jsonb, integer) from public, anon, authenticated;

-- a whole number between lo and hi
create or replace function app.template_int_ok(p jsonb, p_lo numeric, p_hi numeric) returns boolean
language sql immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p) = 'number'
              then (p #>> '{}')::numeric = trunc((p #>> '{}')::numeric) and (p #>> '{}')::numeric between p_lo and p_hi
              else false end
$$;
revoke all on function app.template_int_ok(jsonb, numeric, numeric) from public, anon, authenticated;

-- an object whose keys are all in the list
create or replace function app.template_keys_ok(p jsonb, p_keys text[]) returns boolean
language sql immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p) = 'object'
              then not exists (select 1 from jsonb_object_keys(p) k where not (k = any (p_keys)))
              else false end
$$;
revoke all on function app.template_keys_ok(jsonb, text[]) from public, anon, authenticated;

-- an array of at most max elements
create or replace function app.template_list_ok(p jsonb, p_max integer) returns boolean
language sql immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p) = 'array' then jsonb_array_length(p) <= p_max else false end
$$;
revoke all on function app.template_list_ok(jsonb, integer) from public, anon, authenticated;

-- the template part (FLD-05's shape), shared by both kinds
create or replace function app.industry_template_part_problem(p_key text, p_t jsonb) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v jsonb;
  v_a jsonb;
  v_open integer := 0;
  v_won integer := 0;
  v_lost integer := 0;
  v_seen text[] := '{}';
begin
  if not app.template_keys_ok(p_t, array['industry', 'title', 'pipeline', 'statuses', 'sources', 'fields', 'automations'])
     or p_t ->> 'industry' is distinct from p_key or not app.template_text_ok(p_t -> 'title', 80) then
    return 'title';
  end if;

  -- pipeline: none, or a name and 1..20 stages (at least one open, at most one won and one lost, names once)
  if jsonb_typeof(p_t -> 'pipeline') is distinct from 'null' then
    if not app.template_keys_ok(p_t -> 'pipeline', array['name', 'stages'])
       or not app.template_text_ok(p_t -> 'pipeline' -> 'name', 80)
       or not app.template_list_ok(p_t -> 'pipeline' -> 'stages', 20)
       or jsonb_array_length(p_t -> 'pipeline' -> 'stages') = 0 then
      return 'pipeline';
    end if;
    for v in select e.value from jsonb_array_elements(p_t -> 'pipeline' -> 'stages') e loop
      if not app.template_keys_ok(v, array['name', 'kind', 'probability', 'rot_days'])
         or not app.template_text_ok(v -> 'name', 80)
         or (v ->> 'name') = any (v_seen)
         or v ->> 'kind' is null or v ->> 'kind' not in ('open', 'won', 'lost')
         or not app.template_int_ok(v -> 'probability', 0, 100)
         or not (coalesce(jsonb_typeof(v -> 'rot_days'), '') = 'null' or app.template_int_ok(v -> 'rot_days', 1, 365)) then
        return 'pipeline';
      end if;
      v_seen := v_seen || (v ->> 'name');
      if v ->> 'kind' = 'open' then v_open := v_open + 1;
      elsif v ->> 'kind' = 'won' then v_won := v_won + 1;
      else v_lost := v_lost + 1;
      end if;
    end loop;
    if v_open = 0 or v_won > 1 or v_lost > 1 then
      return 'pipeline';
    end if;
  end if;

  -- lead statuses and sources: up to 20 names of 1..60, each once (ignoring case; names are already trimmed)
  if not app.template_list_ok(p_t -> 'statuses', 20)
     or exists (select 1 from jsonb_array_elements(p_t -> 'statuses') e where not app.template_text_ok(e.value, 60))
     or (select count(distinct lower(e.value #>> '{}')) from jsonb_array_elements(p_t -> 'statuses') e)
        <> jsonb_array_length(p_t -> 'statuses') then
    return 'statuses';
  end if;
  if not app.template_list_ok(p_t -> 'sources', 20)
     or exists (select 1 from jsonb_array_elements(p_t -> 'sources') e where not app.template_text_ok(e.value, 60))
     or (select count(distinct lower(e.value #>> '{}')) from jsonb_array_elements(p_t -> 'sources') e)
        <> jsonb_array_length(p_t -> 'sources') then
    return 'sources';
  end if;

  -- custom fields: up to 30, the template field types (TemplateFieldType), a key once per record type
  if not app.template_list_ok(p_t -> 'fields', 30) then
    return 'fields';
  end if;
  v_seen := '{}';
  for v in select e.value from jsonb_array_elements(p_t -> 'fields') e loop
    if not app.template_keys_ok(v, array['object_type', 'key', 'label', 'field_type', 'options', 'privacy_class'])
       or v ->> 'object_type' is null or v ->> 'object_type' not in ('lead', 'contact', 'company', 'deal')
       or jsonb_typeof(v -> 'key') is distinct from 'string' or (v ->> 'key') !~ '^[a-z][a-z0-9_]{0,39}$'
       or (v ->> 'object_type') || ':' || (v ->> 'key') = any (v_seen)
       or not app.template_text_ok(v -> 'label', 80)
       or v ->> 'field_type' is null
       or v ->> 'field_type' not in ('text', 'number', 'currency', 'percent', 'select', 'multi_select', 'checkbox', 'date', 'url')
       or not app.template_list_ok(v -> 'options', 50)
       or exists (select 1 from jsonb_array_elements(v -> 'options') o where not app.template_text_ok(o.value, 80))
       or (select count(distinct o.value) from jsonb_array_elements(v -> 'options') o) <> jsonb_array_length(v -> 'options')
       or ((v ->> 'field_type') in ('select', 'multi_select')) <> (jsonb_array_length(v -> 'options') > 0)
       or (v ? 'privacy_class' and jsonb_typeof(v -> 'privacy_class') <> 'null'
           and coalesce(v ->> 'privacy_class', '') not in ('personal', 'sensitive')) then
      return 'fields';
    end if;
    v_seen := v_seen || ((v ->> 'object_type') || ':' || (v ->> 'key'));
  end loop;

  -- automations (added switched off): up to 10, the triggers and steps apply_industry_template writes, every step list
  -- one the engine accepts (app.automation_actions_ok)
  if not app.template_list_ok(p_t -> 'automations', 10) then
    return 'automations';
  end if;
  v_seen := '{}';
  for v in select e.value from jsonb_array_elements(p_t -> 'automations') e loop
    if not app.template_keys_ok(v, array['key', 'name', 'entity_type', 'trigger_type', 'trigger_config', 'actions'])
       or jsonb_typeof(v -> 'key') is distinct from 'string' or (v ->> 'key') !~ '^[a-z][a-z0-9_]{0,39}$'
       or (v ->> 'key') = any (v_seen)
       or not app.template_text_ok(v -> 'name', 80)
       -- the lists of TemplateAutomation (templates.ts) and stored.ts (tests/unit/platform-templates.test.ts compares)
       or v ->> 'entity_type' is null or v ->> 'entity_type' not in ('lead', 'contact', 'deal')
       or v ->> 'trigger_type' is null
       or v ->> 'trigger_type' not in ('created', 'deal_won', 'stuck_in_stage', 'no_activity')
       or ((v ->> 'trigger_type') in ('deal_won', 'stuck_in_stage') and v ->> 'entity_type' <> 'deal')
       or jsonb_typeof(v -> 'trigger_config') is distinct from 'object'
       or ((v ->> 'trigger_type') in ('created', 'deal_won') and v -> 'trigger_config' <> '{}'::jsonb)
       or ((v ->> 'trigger_type') in ('stuck_in_stage', 'no_activity')
           and not (app.template_keys_ok(v -> 'trigger_config', array['days'])
                    and app.template_int_ok(v -> 'trigger_config' -> 'days', 1, 365)))
       or not app.template_list_ok(v -> 'actions', 10)
       or not app.automation_actions_ok(v -> 'actions') then
      return 'automations';
    end if;
    for v_a in select e.value from jsonb_array_elements(v -> 'actions') e loop
      if v_a ->> 'type' = 'create_task' then
        if not app.template_keys_ok(v_a, array['type', 'title', 'task_type', 'assign', 'due_in_minutes', 'due_in_days'])
           or not app.template_text_ok(v_a -> 'title', 200)
           or v_a ->> 'task_type' is null or v_a ->> 'task_type' not in ('todo', 'call', 'meeting', 'follow_up')
           or v_a ->> 'assign' is distinct from 'owner'
           or (v_a ? 'due_in_minutes' and not app.template_int_ok(v_a -> 'due_in_minutes', 0, 10080))
           or (v_a ? 'due_in_days' and not app.template_int_ok(v_a -> 'due_in_days', 0, 365))
           or (v_a ? 'due_in_minutes' and v_a ? 'due_in_days') then
          return 'automations';
        end if;
      elsif v_a ->> 'type' = 'notify' then
        if not app.template_keys_ok(v_a, array['type', 'to', 'title'])
           or v_a ->> 'to' is null or v_a ->> 'to' not in ('owner', 'admins')
           or not app.template_text_ok(v_a -> 'title', 200) then
          return 'automations';
        end if;
      else
        return 'automations';
      end if;
    end loop;
    v_seen := v_seen || (v ->> 'key');
  end loop;
  return null;
end;
$$;
revoke all on function app.industry_template_part_problem(text, jsonb) from public, anon, authenticated;

-- products of a template (FLD-05: product | service) or of a kit (also punch_card with its punch part)
create or replace function app.industry_template_products_problem(p_products jsonb, p_kit boolean) returns boolean
language plpgsql immutable
set search_path = ''
as $$
declare
  v jsonb;
  v_seen text[] := '{}';
begin
  if p_products is null then
    return false;
  end if;
  if not app.template_list_ok(p_products, 20) then
    return true;
  end if;
  for v in select e.value from jsonb_array_elements(p_products) e loop
    if not app.template_keys_ok(v, case when p_kit then array['name', 'kind', 'price_agorot', 'billing', 'punch']
                                        else array['name', 'kind', 'price_agorot', 'billing'] end)
       or not app.template_text_ok(v -> 'name', 200)
       or (v ->> 'name') = any (v_seen)
       or v ->> 'kind' is null
       or v ->> 'kind' not in (case when p_kit then 'punch_card' else 'product' end, 'product', 'service')
       or not app.template_int_ok(v -> 'price_agorot', 0, 1000000000000)
       or v ->> 'billing' is null or v ->> 'billing' not in ('one_time', 'monthly') then
      return true;
    end if;
    if p_kit then
      if v ->> 'kind' = 'punch_card' then
        if not app.template_keys_ok(v -> 'punch', array['entries', 'validity_count', 'validity_unit', 'meeting_type'])
           or not app.template_int_ok(v -> 'punch' -> 'entries', 1, 1000)
           or not app.template_int_ok(v -> 'punch' -> 'validity_count', 1, 3660)
           or v -> 'punch' ->> 'validity_unit' is null or v -> 'punch' ->> 'validity_unit' not in ('days', 'months')
           or not (coalesce(jsonb_typeof(v -> 'punch' -> 'meeting_type'), '') = 'null' or app.template_text_ok(v -> 'punch' -> 'meeting_type', 80)) then
          return true;
        end if;
      elsif jsonb_typeof(v -> 'punch') is distinct from 'null' then
        return true;
      end if;
    end if;
    v_seen := v_seen || (v ->> 'name');
  end loop;
  return false;
end;
$$;
revoke all on function app.industry_template_products_problem(jsonb, boolean) from public, anon, authenticated;

create or replace function app.industry_template_problem(p_key text, p_kind text, p_body jsonb, p_products jsonb) returns text
language plpgsql stable
set search_path = ''
as $$
declare
  v jsonb;
  v_problem text;
  v_seen text[] := '{}';
  v_fields jsonb;
begin
  if p_key is null or p_key !~ '^[a-z][a-z0-9_]{1,39}$' then
    return 'key';
  end if;
  if p_kind is null or p_kind not in ('template', 'kit') or jsonb_typeof(p_body) is distinct from 'object' then
    return 'body';
  end if;

  if p_kind = 'template' then
    v_problem := app.industry_template_part_problem(p_key, p_body);
    if v_problem is not null then
      return v_problem;
    end if;
    if p_products is null or app.industry_template_products_problem(p_products, false) then
      return 'products';
    end if;
    return null;
  end if;

  -- a kit: its template part, then the extras; no separate products (they are in the kit)
  if p_products is not null
     or not app.template_keys_ok(p_body, array['template', 'products', 'meeting_types', 'message_templates',
                                               'whatsapp_templates', 'form', 'views']) then
    return 'body';
  end if;
  v_problem := app.industry_template_part_problem(p_key, p_body -> 'template');
  if v_problem is not null then
    return v_problem;
  end if;
  if p_body -> 'products' is null or app.industry_template_products_problem(p_body -> 'products', true) then
    return 'products';
  end if;

  if not app.template_list_ok(p_body -> 'meeting_types', 20) then
    return 'meeting_types';
  end if;
  for v in select e.value from jsonb_array_elements(p_body -> 'meeting_types') e loop
    if not app.template_keys_ok(v, array['name', 'duration_minutes', 'meeting_format', 'buffer_before_minutes',
                                         'buffer_after_minutes', 'color', 'product'])
       or not app.template_text_ok(v -> 'name', 80)
       or lower(v ->> 'name') = any (v_seen)
       or not app.template_int_ok(v -> 'duration_minutes', 5, 720)
       or v ->> 'meeting_format' is null or v ->> 'meeting_format' not in ('in_person', 'phone', 'video', 'other')
       or not app.template_int_ok(v -> 'buffer_before_minutes', 0, 240)
       or not app.template_int_ok(v -> 'buffer_after_minutes', 0, 240)
       or v ->> 'color' is null or v ->> 'color' not in ('accent', 'success', 'warning', 'danger', 'neutral')
       or not (coalesce(jsonb_typeof(v -> 'product'), '') = 'null' or app.template_text_ok(v -> 'product', 200)) then
      return 'meeting_types';
    end if;
    v_seen := v_seen || lower(v ->> 'name');
  end loop;

  -- message templates: marketing only (021252), the MSG-02 merge fields and HEB-01 blocks
  if not app.template_list_ok(p_body -> 'message_templates', 20) then
    return 'message_templates';
  end if;
  v_seen := '{}';
  for v in select e.value from jsonb_array_elements(p_body -> 'message_templates') e loop
    if not app.template_keys_ok(v, array['name', 'channel', 'message_type', 'subject', 'body'])
       or not app.template_text_ok(v -> 'name', 80)
       or lower(v ->> 'name') = any (v_seen)
       or v ->> 'channel' is null or v ->> 'channel' not in ('email', 'sms', 'whatsapp')
       or v ->> 'message_type' is distinct from 'marketing'
       or coalesce(jsonb_typeof(v -> 'subject'), '') not in ('string', 'null')
       or (v ->> 'channel' = 'email') <> (jsonb_typeof(v -> 'subject') = 'string')
       or (jsonb_typeof(v -> 'subject') = 'string' and not app.template_text_ok(v -> 'subject', 150))
       or jsonb_typeof(v -> 'body') is distinct from 'string'
       or char_length(v ->> 'body') not between 1 and 2000 or (v ->> 'body') <> btrim(v ->> 'body')
       or app.message_unknown_field(v ->> 'body') is not null
       or app.message_unknown_field(coalesce(v ->> 'subject', '')) is not null
       or app.template_variant_problem(v ->> 'body') is not null then
      return 'message_templates';
    end if;
    v_seen := v_seen || lower(v ->> 'name');
  end loop;

  if not app.template_list_ok(p_body -> 'whatsapp_templates', 20) then
    return 'whatsapp_templates';
  end if;
  v_seen := '{}';
  for v in select e.value from jsonb_array_elements(p_body -> 'whatsapp_templates') e loop
    if not app.template_keys_ok(v, array['name', 'body'])
       or not app.template_text_ok(v -> 'name', 80)
       or lower(v ->> 'name') = any (v_seen)
       or jsonb_typeof(v -> 'body') is distinct from 'string'
       or char_length(v ->> 'body') not between 1 and 1000 or (v ->> 'body') <> btrim(v ->> 'body')
       or app.template_variant_problem(v ->> 'body') is not null then
      return 'whatsapp_templates';
    end if;
    v_seen := v_seen || lower(v ->> 'name');
  end loop;

  -- the web form (added switched off): the forms table's limits and its field list rule
  v := p_body -> 'form';
  if not app.template_keys_ok(v, array['name', 'title', 'intro', 'submit_label', 'success_message', 'fields'])
     or not app.template_text_ok(v -> 'name', 80)
     or not app.template_text_ok(v -> 'title', 120)
     or not coalesce(jsonb_typeof(v -> 'intro') = 'string' and char_length(v ->> 'intro') between 1 and 500, false)
     or not app.template_text_ok(v -> 'submit_label', 40)
     or not coalesce(jsonb_typeof(v -> 'success_message') = 'string' and char_length(v ->> 'success_message') between 1 and 300, false)
     or not app.template_list_ok(v -> 'fields', 30) or jsonb_array_length(v -> 'fields') = 0
     or exists (select 1 from jsonb_array_elements(v -> 'fields') e
                 where not app.template_keys_ok(e.value, array['key', 'required'])
                    or jsonb_typeof(e.value -> 'required') is distinct from 'boolean') then
    return 'form';
  end if;
  select jsonb_agg(jsonb_build_object('key', e.value ->> 'key', 'required', (e.value ->> 'required')::boolean))
    into v_fields from jsonb_array_elements(v -> 'fields') e;
  if not app.form_fields_ok(v_fields) then
    return 'form';
  end if;

  -- saved lead views by a lead status
  if not app.template_list_ok(p_body -> 'views', 10) then
    return 'views';
  end if;
  v_seen := '{}';
  for v in select e.value from jsonb_array_elements(p_body -> 'views') e loop
    if not app.template_keys_ok(v, array['object_type', 'name', 'status'])
       or v ->> 'object_type' is distinct from 'lead'
       or not app.template_text_ok(v -> 'name', 80)
       or (v ->> 'name') = any (v_seen)
       or not app.template_text_ok(v -> 'status', 60) then
      return 'views';
    end if;
    v_seen := v_seen || (v ->> 'name');
  end loop;
  return null;
end;
$$;
revoke all on function app.industry_template_problem(text, text, jsonb, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Validation of an automation template. p_rule is the builder's form (stored, with its placeholders); p_db_rule is the
-- same rule as the app converted it with the builder's rules (toDbRule) for a sample business: the engine's checks run on
-- it here. A business's own save runs every check again on its own lists.
-- ----------------------------------------------------------------------------
create or replace function app.automation_template_problem(
  p_title text, p_description text, p_missing text, p_rule jsonb, p_db_rule jsonb
) returns text
language plpgsql stable
set search_path = ''
as $$
declare
  v jsonb;
begin
  if p_title is null or char_length(btrim(p_title)) not between 1 and 80 then
    return 'title';
  end if;
  if p_description is null or char_length(btrim(p_description)) not between 1 and 600 then
    return 'description';
  end if;
  if p_missing is not null and char_length(btrim(p_missing)) not between 1 and 300 then
    return 'missing';
  end if;
  -- the builder's form: a name, a trigger, conditions and 1..60 steps; a placeholder only where the app fills one; at
  -- most 20,000 characters of JSON and only the builder's own keys (ruleSchema; tests/unit/platform-templates compares)
  if jsonb_typeof(p_rule) is distinct from 'object'
     or char_length(p_rule::text) > 20000
     or not app.template_keys_ok(p_rule, array['name', 'trigger', 'trigger_to', 'trigger_number', 'trigger_field',
          'trigger_direction', 'trigger_days', 'trigger_value', 'trigger_form_id', 'trigger_frequency', 'trigger_time',
          'trigger_weekdays', 'trigger_doc_types', 'trigger_min', 'conditions', 'actions'])
     or jsonb_typeof(p_rule -> 'name') is distinct from 'string' or char_length(btrim(p_rule ->> 'name')) not between 1 and 80
     or jsonb_typeof(p_rule -> 'trigger') is distinct from 'string'
     or jsonb_typeof(p_rule -> 'conditions') is distinct from 'array'
     or jsonb_typeof(p_rule -> 'actions') is distinct from 'array'
     or jsonb_array_length(p_rule -> 'actions') not between 1 and 60
     or (jsonb_typeof(p_rule -> 'trigger_to') = 'object'
         and not (app.template_keys_ok(p_rule -> 'trigger_to', array['status_name'])
                  and app.template_text_ok(p_rule -> 'trigger_to' -> 'status_name', 60)))
     or exists (select 1 from jsonb_each(p_rule) e
                 where jsonb_typeof(e.value) = 'object' and e.key <> 'trigger_to') then
    return 'rule';
  end if;
  for v in select e.value from jsonb_array_elements(p_rule -> 'actions') e loop
    if jsonb_typeof(v) <> 'object'
       or exists (select 1 from jsonb_each(v) f
                   where jsonb_typeof(f.value) = 'object'
                     and not (f.key = 'pipeline_id' and v ->> 'type' = 'create_deal'
                              and f.value = '{"pipeline": "first_open"}'::jsonb)) then
      return 'rule';
    end if;
  end loop;
  -- the converted rule: the automations table's limits and the engine's own step and condition rules
  if jsonb_typeof(p_db_rule) is distinct from 'object'
     or char_length(p_db_rule::text) > 20000
     or jsonb_typeof(p_db_rule -> 'name') is distinct from 'string'
     or char_length(btrim(p_db_rule ->> 'name')) not between 1 and 80
     or p_db_rule ->> 'name' is distinct from p_rule ->> 'name'
     or p_db_rule ->> 'entity_type' is null
     or p_db_rule ->> 'entity_type' not in ('lead', 'contact', 'company', 'deal', 'task')
     or jsonb_typeof(p_db_rule -> 'trigger_type') is distinct from 'string'
     or (p_db_rule ->> 'trigger_type') !~ '^[a-z_]{1,40}$'
     or jsonb_typeof(p_db_rule -> 'trigger_config') is distinct from 'object'
     or jsonb_typeof(p_db_rule -> 'conditions') is distinct from 'array'
     or not app.automation_conditions_ok(p_db_rule -> 'conditions')
     or not app.automation_actions_ok(p_db_rule -> 'actions') then
    return 'converted';
  end if;
  return null;
end;
$$;
revoke all on function app.automation_template_problem(text, text, text, jsonb, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Automation templates, version 1 = the code's TEMPLATES (src/features/automations/templates.ts)
-- ----------------------------------------------------------------------------
insert into app.automation_template_keys (key, position)
values ('new_lead_callback', 0), ('no_answer_attempts', 1), ('stuck_deal', 2), ('meeting_reminder', 3), ('birthday', 4),
       ('review_after_won', 5), ('renewal_30d', 6), ('renewal_deal_30d', 7)
on conflict (key) do nothing;

insert into app.automation_template_versions (key, version, title, description, missing, rule, note)
select s.key, 1, s.title, s.description, s.missing, s.rule, 'הגרסה הראשונה, מהקוד'
  from (values
    ('new_lead_callback', 'ליד חדש: לחזור תוך 15 דקות',
     'כל ליד חדש מקבל משימת שיחה לאחראי, עם מועד בעוד 15 דקות, והאחראי מקבל התראה. (שליחת WhatsApp אוטומטית תתווסף כשיחובר WhatsApp.)',
     null::text,
     $r${"name":"ליד חדש: לחזור תוך 15 דקות","trigger":"lead:created","conditions":[],"actions":[{"type":"create_task","title":"להתקשר ל{{name}}","due_amount":15,"due_unit":"minutes","assign":"owner","task_type":"call"},{"type":"notify","to":"owner","title":"ליד חדש: {{name}}"}]}$r$::jsonb),
    ('no_answer_attempts', 'ליד שלא ענה: עוד 3 ניסיונות ב-5 ימים',
     'כשליד עובר לסטטוס "לא ענה", נוצרות שלוש משימות שיחה: מחר, בעוד 3 ימים ובעוד 5 ימים.',
     null::text,
     $r${"name":"ליד שלא ענה: עוד 3 ניסיונות","trigger":"lead:status","trigger_to":{"status_name":"לא ענה"},"conditions":[],"actions":[{"type":"create_task","title":"ניסיון 1: להתקשר ל{{name}}","due_amount":1,"due_unit":"days","assign":"owner","task_type":"call"},{"type":"create_task","title":"ניסיון 2: להתקשר ל{{name}}","due_amount":3,"due_unit":"days","assign":"owner","task_type":"call"},{"type":"create_task","title":"ניסיון 3: להתקשר ל{{name}}","due_amount":5,"due_unit":"days","assign":"owner","task_type":"call"}]}$r$::jsonb),
    ('stuck_deal', 'עסקה תקועה: התראה למנהל',
     'עסקה פתוחה שלא זזה שלב 14 ימים: התראה לאחראי ולמנהלי המערכת.',
     null::text,
     $r${"name":"עסקה תקועה 14 ימים","trigger":"deal:stuck","trigger_number":14,"conditions":[],"actions":[{"type":"notify","to":"owner","title":"העסקה {{name}} לא זזה שבועיים"},{"type":"notify","to":"admins","title":"עסקה תקועה: {{name}}"}]}$r$::jsonb),
    ('meeting_reminder', 'תזכורת לפגישה',
     'שעה לפני משימה מסוג "פגישה", מי שאחראי עליה מקבל תזכורת.',
     null::text,
     $r${"name":"תזכורת לפגישה","trigger":"task:due_soon","trigger_number":60,"conditions":[{"key":"task_type","value":"meeting"}],"actions":[{"type":"notify","to":"owner","title":"תזכורת: {{name}} בעוד שעה"}]}$r$::jsonb),
    ('birthday', 'ברכת יום הולדת',
     'ביום ההולדת של איש קשר נוצרת משימה לאחראי לשלוח ברכה. (שליחה אוטומטית תתווסף כשיחובר WhatsApp או אימייל.)',
     null::text,
     $r${"name":"ברכת יום הולדת","trigger":"contact:birthday","conditions":[],"actions":[{"type":"create_task","title":"לשלוח ברכת יום הולדת ל{{name}}","due_amount":0,"due_unit":"minutes","assign":"owner","task_type":"todo"}]}$r$::jsonb),
    ('review_after_won', 'בקשת חוות דעת אחרי סגירה',
     'שלושה ימים אחרי שעסקה נסגרה בהצלחה, משימה לאחראי לבקש חוות דעת מהלקוח.',
     null::text,
     $r${"name":"בקשת חוות דעת אחרי סגירה","trigger":"deal:won","conditions":[],"actions":[{"type":"create_task","title":"לבקש חוות דעת על {{name}}","due_amount":3,"due_unit":"days","assign":"owner","task_type":"follow_up"}]}$r$::jsonb),
    ('renewal_30d', 'תזכורת חידוש 30 יום לפני',
     '30 יום לפני תאריך החידוש של עסקה, משימה לאחראי לדבר עם הלקוח על החידוש.',
     null::text,
     $r${"name":"תזכורת חידוש 30 יום לפני","trigger":"deal:date","trigger_field":"renewal_date","trigger_direction":"before","trigger_days":30,"conditions":[],"actions":[{"type":"create_task","title":"לדבר עם הלקוח על חידוש {{name}}","due_amount":0,"due_unit":"none","assign":"owner","task_type":"follow_up"}]}$r$::jsonb),
    ('renewal_deal_30d', 'עסקת חידוש 30 יום לפני',
     '30 יום לפני תאריך החידוש של עסקה נוצרת עסקת חידוש לאותו לקוח, באותו תהליך מכירה, באחריות האחראי על העסקה, ומקושרת לעסקה המקורית. היא מקבלת את ההכנסה החוזרת ואת השורות של העסקה המקורית, לתקופה הבאה. האחראי מקבל משימה לטפל בה.',
     'התבנית צריכה תהליך מכירה עם שלב פתוח. הוסיפו שלב פתוח בהגדרות תהליכי המכירה ונסו שוב.',
     $r${"name":"עסקת חידוש 30 יום לפני","trigger":"deal:date","trigger_field":"renewal_date","trigger_direction":"before","trigger_days":30,"conditions":[],"actions":[{"type":"create_deal","name":"חידוש: {{name}}","pipeline_id":{"pipeline":"first_open"},"pipeline_source":"1","copy_source":"1","assign":"owner"},{"type":"create_task","title":"לטפל בחידוש {{name}}","due_amount":0,"due_unit":"none","assign":"owner","task_type":"follow_up"}]}$r$::jsonb)
  ) as s(key, title, description, missing, rule)
 where not exists (select 1 from app.automation_template_versions v where v.key = s.key);

-- ----------------------------------------------------------------------------
-- What a business reads: the current version of every template (product content, nothing of any business)
-- ----------------------------------------------------------------------------
create or replace function public.industry_templates_current() returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'key', k.key, 'kind', k.kind, 'version', v.version, 'body', v.body, 'products', v.products)
           order by case k.kind when 'kit' then 0 else 1 end, k.position, k.key), '[]'::jsonb)
    from app.industry_template_keys k
    join lateral (select x.version, x.body, x.products from app.industry_template_versions x
                   where x.key = k.key order by x.version desc limit 1) v on true
   where auth.uid() is not null
$$;
revoke all on function public.industry_templates_current() from public, anon;
grant execute on function public.industry_templates_current() to authenticated;

create or replace function public.automation_templates_current() returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'key', k.key, 'version', v.version, 'title', v.title, 'description', v.description,
           'missing', v.missing, 'rule', v.rule)
           order by k.position, k.key), '[]'::jsonb)
    from app.automation_template_keys k
    join lateral (select x.* from app.automation_template_versions x
                   where x.key = k.key order by x.version desc limit 1) v on true
   where auth.uid() is not null
$$;
revoke all on function public.automation_templates_current() from public, anon;
grant execute on function public.automation_templates_current() to authenticated;

-- ----------------------------------------------------------------------------
-- Platform: read (every platform role) and write (the platform owner only, logged)
-- ----------------------------------------------------------------------------
create or replace function public.platform_list_templates() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  return jsonb_build_object(
    'industry', coalesce((
      select jsonb_agg(jsonb_build_object(
               'key', k.key, 'kind', k.kind, 'title',
               case k.kind when 'kit' then v.body -> 'template' ->> 'title' else v.body ->> 'title' end,
               'version', v.version, 'updated_at', v.created_at,
               'businesses', (select count(distinct a.organization_id) from app.industry_template_applications a where a.key = k.key))
             order by case k.kind when 'kit' then 0 else 1 end, k.position, k.key)
        from app.industry_template_keys k
        join lateral (select x.version, x.body, x.created_at from app.industry_template_versions x
                       where x.key = k.key order by x.version desc limit 1) v on true), '[]'::jsonb),
    'automation', coalesce((
      select jsonb_agg(jsonb_build_object('key', k.key, 'title', v.title, 'version', v.version, 'updated_at', v.created_at)
             order by k.position, k.key)
        from app.automation_template_keys k
        join lateral (select x.version, x.title, x.created_at from app.automation_template_versions x
                       where x.key = k.key order by x.version desc limit 1) v on true), '[]'::jsonb));
end;
$$;
revoke all on function public.platform_list_templates() from public, anon;
grant execute on function public.platform_list_templates() to authenticated;

-- one industry template: its newest 50 versions and how many businesses got each version (counts only)
create or replace function public.platform_industry_template(p_key text) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_kind text;
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  select k.kind into v_kind from app.industry_template_keys k where k.key = p_key;
  if v_kind is null then
    raise exception 'template not found' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'key', p_key, 'kind', v_kind,
    'versions', coalesce((
      select jsonb_agg(jsonb_build_object('version', x.version, 'body', x.body, 'products', x.products, 'note', x.note,
                                          'created_at', x.created_at) order by x.version desc)
        from (select * from app.industry_template_versions v where v.key = p_key order by v.version desc limit 50) x), '[]'::jsonb),
    'applied', coalesce((
      select jsonb_agg(jsonb_build_object('version', a.version, 'businesses', a.n) order by a.version desc nulls last)
        from (select version, count(distinct organization_id) as n from app.industry_template_applications
               where key = p_key group by version) a), '[]'::jsonb));
end;
$$;
revoke all on function public.platform_industry_template(text) from public, anon;
grant execute on function public.platform_industry_template(text) to authenticated;

create or replace function public.platform_automation_template(p_key text) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  if not exists (select 1 from app.automation_template_keys k where k.key = p_key) then
    raise exception 'template not found' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'key', p_key,
    'versions', coalesce((
      select jsonb_agg(jsonb_build_object('version', x.version, 'title', x.title, 'description', x.description,
                                          'missing', x.missing, 'rule', x.rule, 'note', x.note, 'created_at', x.created_at)
                       order by x.version desc)
        from (select * from app.automation_template_versions v where v.key = p_key order by v.version desc limit 50) x), '[]'::jsonb));
end;
$$;
revoke all on function public.platform_automation_template(text) from public, anon;
grant execute on function public.platform_automation_template(text) to authenticated;

-- One version of an automation template, any version (the detail screen lists only the newest 50)
create or replace function public.platform_automation_template_version(p_key text, p_version integer) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  select jsonb_build_object('version', x.version, 'title', x.title, 'description', x.description, 'missing', x.missing,
                            'rule', x.rule, 'note', x.note, 'created_at', x.created_at)
    into v from app.automation_template_versions x where x.key = p_key and x.version = p_version;
  if v is null then
    raise exception 'version not found' using errcode = 'P0002';
  end if;
  return v;
end;
$$;
revoke all on function public.platform_automation_template_version(text, integer) from public, anon;
grant execute on function public.platform_automation_template_version(text, integer) to authenticated;

-- Saves a new version of an industry template or kit (a new key with its kind, or the next version of a key; the kind
-- of a key never changes). The same content as the current version saves nothing. Answers {version, changed}, or {problem} (nothing saved).
create or replace function public.platform_save_industry_template(
  p_key text, p_kind text, p_body jsonb, p_products jsonb, p_note text
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_kind text;
  v_problem text;
  v_cur_version integer;
  v_cur_body jsonb;
  v_cur_products jsonb;
  v_version integer;
  v_note text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '[[:space:]]+', ' ', 'g')), '');
begin
  perform app.require_platform(array[]::text[]);
  if p_key is null or p_key !~ '^[a-z][a-z0-9_]{1,39}$' then
    raise exception 'invalid key' using errcode = '22023', hint = 'platform_template:key';
  end if;
  if v_note is not null and char_length(v_note) > 300 then
    raise exception 'the note is too long' using errcode = '22023', hint = 'platform_template:note';
  end if;
  -- one save at a time per key
  perform pg_advisory_xact_lock(hashtextextended('industry_template:' || p_key, 0));
  select k.kind into v_kind from app.industry_template_keys k where k.key = p_key;
  if v_kind is not null and p_kind is distinct from v_kind then
    raise exception 'the kind of a template never changes' using errcode = '22023', hint = 'platform_template:kind';
  end if;
  v_problem := app.industry_template_problem(p_key, p_kind, p_body, p_products);
  if v_problem is not null then
    -- answered, not raised: the part that is wrong is a closed code (app.industry_template_problem /
    -- app.automation_template_problem), nothing of the content
    return jsonb_build_object('problem', v_problem);
  end if;
  if v_kind is null then
    if (select count(*) from app.industry_template_keys) >= 200 then
      raise exception 'too many templates' using errcode = '22023', hint = 'platform_template:max';
    end if;
    insert into app.industry_template_keys (key, kind, position, created_by)
    values (p_key, p_kind, coalesce((select max(position) + 1 from app.industry_template_keys), 0), auth.uid());
  end if;
  select v.version, v.body, v.products into v_cur_version, v_cur_body, v_cur_products
    from app.industry_template_versions v where v.key = p_key order by v.version desc limit 1;
  if v_cur_version is not null and v_cur_body = p_body and v_cur_products is not distinct from p_products then
    return jsonb_build_object('version', v_cur_version, 'changed', false);
  end if;
  v_version := coalesce(v_cur_version, 0) + 1;
  insert into app.industry_template_versions (key, version, body, products, note, created_by)
  values (p_key, v_version, p_body, p_products, v_note, auth.uid());
  perform app.log_platform('industry_template.save', null,
    jsonb_build_object('key', p_key, 'kind', p_kind, 'version', v_version, 'note', v_note));
  return jsonb_build_object('version', v_version, 'changed', true);
end;
$$;
revoke all on function public.platform_save_industry_template(text, text, jsonb, jsonb, text) from public, anon;
grant execute on function public.platform_save_industry_template(text, text, jsonb, jsonb, text) to authenticated;

-- An earlier version again, as a new version (checked by today's rules)
create or replace function public.platform_restore_industry_template(p_key text, p_version integer) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_body jsonb;
  v_products jsonb;
  v_kind text;
begin
  perform app.require_platform(array[]::text[]);
  select k.kind, v.body, v.products into v_kind, v_body, v_products
    from app.industry_template_keys k join app.industry_template_versions v on v.key = k.key
   where k.key = p_key and v.version = p_version;
  if v_kind is null then
    raise exception 'version not found' using errcode = 'P0002';
  end if;
  return public.platform_save_industry_template(p_key, v_kind, v_body, v_products, 'שחזור גרסה ' || p_version);
end;
$$;
revoke all on function public.platform_restore_industry_template(text, integer) from public, anon;
grant execute on function public.platform_restore_industry_template(text, integer) to authenticated;

create or replace function public.platform_save_automation_template(
  p_key text, p_title text, p_description text, p_missing text, p_rule jsonb, p_db_rule jsonb, p_note text
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_problem text;
  v_cur_version integer;
  v_cur_title text;
  v_cur_description text;
  v_cur_missing text;
  v_cur_rule jsonb;
  v_version integer;
  v_title text := btrim(coalesce(p_title, ''));
  v_description text := btrim(coalesce(p_description, ''));
  v_missing text := nullif(btrim(coalesce(p_missing, '')), '');
  v_note text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '[[:space:]]+', ' ', 'g')), '');
begin
  perform app.require_platform(array[]::text[]);
  if p_key is null or p_key !~ '^[a-z][a-z0-9_]{1,39}$' then
    raise exception 'invalid key' using errcode = '22023', hint = 'platform_template:key';
  end if;
  if v_note is not null and char_length(v_note) > 300 then
    raise exception 'the note is too long' using errcode = '22023', hint = 'platform_template:note';
  end if;
  v_problem := app.automation_template_problem(v_title, v_description, v_missing, p_rule, p_db_rule);
  if v_problem is not null then
    -- answered, not raised: the part that is wrong is a closed code (app.industry_template_problem /
    -- app.automation_template_problem), nothing of the content
    return jsonb_build_object('problem', v_problem);
  end if;
  perform pg_advisory_xact_lock(hashtextextended('automation_template:' || p_key, 0));
  if not exists (select 1 from app.automation_template_keys k where k.key = p_key) then
    if (select count(*) from app.automation_template_keys) >= 200 then
      raise exception 'too many templates' using errcode = '22023', hint = 'platform_template:max';
    end if;
    insert into app.automation_template_keys (key, position, created_by)
    values (p_key, coalesce((select max(position) + 1 from app.automation_template_keys), 0), auth.uid());
  end if;
  select v.version, v.title, v.description, v.missing, v.rule
    into v_cur_version, v_cur_title, v_cur_description, v_cur_missing, v_cur_rule
    from app.automation_template_versions v where v.key = p_key order by v.version desc limit 1;
  if v_cur_version is not null and v_cur_title = v_title and v_cur_description = v_description
     and v_cur_missing is not distinct from v_missing and v_cur_rule = p_rule then
    return jsonb_build_object('version', v_cur_version, 'changed', false);
  end if;
  v_version := coalesce(v_cur_version, 0) + 1;
  insert into app.automation_template_versions (key, version, title, description, missing, rule, note, created_by)
  values (p_key, v_version, v_title, v_description, v_missing, p_rule, v_note, auth.uid());
  perform app.log_platform('automation_template.save', null,
    jsonb_build_object('key', p_key, 'version', v_version, 'note', v_note));
  return jsonb_build_object('version', v_version, 'changed', true);
end;
$$;
revoke all on function public.platform_save_automation_template(text, text, text, text, jsonb, jsonb, text) from public, anon;
grant execute on function public.platform_save_automation_template(text, text, text, text, jsonb, jsonb, text) to authenticated;

-- ----------------------------------------------------------------------------
-- Rollout flags
-- ----------------------------------------------------------------------------
create table if not exists app.rollout_flags (
  key          text primary key
               constraint rollout_flags_key_check check (key ~ '^[a-z][a-z0-9_]{1,59}$'),
  description  text not null
               constraint rollout_flags_description_check check (char_length(btrim(description)) between 1 and 300),
  percent      smallint not null default 0
               constraint rollout_flags_percent_check check (percent between 0 and 100),
  enabled      boolean not null default false,
  allow_orgs   uuid[] not null default '{}'
               constraint rollout_flags_allow_check check (cardinality(allow_orgs) <= 500 and array_position(allow_orgs, null) is null),
  deny_orgs    uuid[] not null default '{}'
               constraint rollout_flags_deny_check check (cardinality(deny_orgs) <= 500 and array_position(deny_orgs, null) is null),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  updated_by   uuid references auth.users (id) on delete set null,
  constraint rollout_flags_lists_apart check (not (allow_orgs && deny_orgs))
);
alter table app.rollout_flags enable row level security;
revoke all on app.rollout_flags from public, anon, authenticated;

-- a business's stable place 0..99 for one flag: the first 32 bits of md5(key:org)
create or replace function app.rollout_bucket(p_org uuid, p_key text) returns integer
language sql immutable
set search_path = ''
as $$
  select (('x' || substr(md5(p_key || ':' || p_org::text), 1, 8))::bit(32)::bigint % 100)::integer
$$;
revoke all on function app.rollout_bucket(uuid, text) from public, anon, authenticated;

create or replace function app.rollout_flag_on(p_flag app.rollout_flags, p_org uuid) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_org is not null and p_flag.enabled and not (p_org = any (p_flag.deny_orgs))
     and (p_org = any (p_flag.allow_orgs) or app.rollout_bucket(p_org, p_flag.key) < p_flag.percent)
$$;
revoke all on function app.rollout_flag_on(app.rollout_flags, uuid) from public, anon, authenticated;

-- THE rule: is the flag on for this business (unknown flag = off)
create or replace function app.rollout_on(p_org uuid, p_key text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select app.rollout_flag_on(f, p_org) from app.rollout_flags f where f.key = p_key), false)
$$;
revoke all on function app.rollout_on(uuid, text) from public, anon, authenticated;

-- The flags on for a business, to its members (and staff in an open support session, app.role_in); else none
create or replace function public.rollout_flags_for(p_org uuid) returns text[]
language sql stable security definer
set search_path = ''
as $$
  select case
           when auth.uid() is null or app.role_in(p_org) is null then '{}'::text[]
           else coalesce((select array_agg(f.key order by f.key) from app.rollout_flags f
                           where app.rollout_flag_on(f, p_org)), '{}'::text[])
         end
$$;
revoke all on function public.rollout_flags_for(uuid) from public, anon;
grant execute on function public.rollout_flags_for(uuid) to authenticated;

create or replace function public.platform_list_rollout_flags() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_total bigint;
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  select count(*) into v_total from public.organizations o where o.deleted_at is null;
  return jsonb_build_object('businesses', v_total, 'flags', coalesce((
    select jsonb_agg(jsonb_build_object(
             'key', f.key, 'description', f.description, 'percent', f.percent, 'enabled', f.enabled,
             'allow', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name) order by o.name)
                                  from public.organizations o where o.id = any (f.allow_orgs)), '[]'::jsonb),
             'deny', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name) order by o.name)
                                 from public.organizations o where o.id = any (f.deny_orgs)), '[]'::jsonb),
             'on_count', (select count(*) from public.organizations o where o.deleted_at is null and app.rollout_flag_on(f, o.id)),
             'updated_at', f.updated_at)
           order by f.key)
      from app.rollout_flags f), '[]'::jsonb));
end;
$$;
revoke all on function public.platform_list_rollout_flags() from public, anon;
grant execute on function public.platform_list_rollout_flags() to authenticated;

-- Adds or changes a flag (the platform owner only). Lists: live businesses, each in one list at most.
create or replace function public.platform_set_rollout_flag(
  p_key text, p_description text, p_percent integer, p_enabled boolean, p_allow uuid[], p_deny uuid[]
) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_old app.rollout_flags%rowtype;
  v_description text := regexp_replace(btrim(coalesce(p_description, '')), '[[:space:]]+', ' ', 'g');
  v_allow uuid[];
  v_deny uuid[];
begin
  perform app.require_platform(array[]::text[]);
  if p_key is null or p_key !~ '^[a-z][a-z0-9_]{1,59}$' then
    raise exception 'invalid key' using errcode = '22023', hint = 'rollout:key';
  end if;
  if char_length(v_description) not between 1 and 300 then
    raise exception 'the description must be 1 to 300 characters' using errcode = '22023', hint = 'rollout:description';
  end if;
  if p_percent is null or p_percent not between 0 and 100 then
    raise exception 'the percent must be 0 to 100' using errcode = '22023', hint = 'rollout:percent';
  end if;
  select coalesce(array_agg(distinct o order by o), '{}') into v_allow from unnest(coalesce(p_allow, '{}'::uuid[])) as o where o is not null;
  select coalesce(array_agg(distinct o order by o), '{}') into v_deny from unnest(coalesce(p_deny, '{}'::uuid[])) as o where o is not null;
  if cardinality(v_allow) > 500 or cardinality(v_deny) > 500 then
    raise exception 'at most 500 businesses in a list' using errcode = '22023', hint = 'rollout:list_max';
  end if;
  if v_allow && v_deny then
    raise exception 'a business is in both lists' using errcode = '22023', hint = 'rollout:both_lists';
  end if;
  if exists (select 1 from unnest(v_allow || v_deny) as o
              where not exists (select 1 from public.organizations g where g.id = o and g.deleted_at is null)) then
    raise exception 'unknown business' using errcode = '22023', hint = 'rollout:unknown_org';
  end if;

  select * into v_old from app.rollout_flags f where f.key = p_key for update;
  if not found and (select count(*) from app.rollout_flags) >= 200 then
    raise exception 'too many flags' using errcode = '22023', hint = 'rollout:max';
  end if;
  insert into app.rollout_flags as f (key, description, percent, enabled, allow_orgs, deny_orgs, updated_by)
  values (p_key, v_description, p_percent, coalesce(p_enabled, false), v_allow, v_deny, auth.uid())
  on conflict (key) do update
    set description = excluded.description, percent = excluded.percent, enabled = excluded.enabled,
        allow_orgs = excluded.allow_orgs, deny_orgs = excluded.deny_orgs,
        updated_at = now(), updated_by = excluded.updated_by;

  perform app.log_platform('rollout.set', null, jsonb_build_object(
    'key', p_key, 'new', v_old.key is null,
    'before', case when v_old.key is null then null else jsonb_build_object(
                'percent', v_old.percent, 'enabled', v_old.enabled, 'allow', to_jsonb(v_old.allow_orgs), 'deny', to_jsonb(v_old.deny_orgs)) end,
    'after', jsonb_build_object('percent', p_percent, 'enabled', coalesce(p_enabled, false),
                                'allow', to_jsonb(v_allow), 'deny', to_jsonb(v_deny))));
end;
$$;
revoke all on function public.platform_set_rollout_flag(text, text, integer, boolean, uuid[], uuid[]) from public, anon;
grant execute on function public.platform_set_rollout_flag(text, text, integer, boolean, uuid[], uuid[]) to authenticated;

-- ----------------------------------------------------------------------------
-- public.apply_industry_template: 021252's body, reading the current stored version once and recording it
-- ----------------------------------------------------------------------------
create or replace function public.apply_industry_template(p_org uuid, p_industry text) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_kit jsonb;
  v_t jsonb;
  v_item jsonb;
  v_name text;
  v_pipeline uuid;
  v_pos integer;
  v_hint text;
  v_open jsonb;
  v_closed jsonb;
  v_names text[];
  v_limits text[] := '{}';
  v_pipelines integer := 0;
  v_stages integer := 0;
  v_statuses integer := 0;
  v_sources integer := 0;
  v_fields integer := 0;
  v_automations integer := 0;
  v_products integer := 0;
  v_meeting_types integer := 0;
  v_message_templates integer := 0;
  v_whatsapp_templates integer := 0;
  v_forms integer := 0;
  v_views integer := 0;
  v_has_products boolean;
  v_id uuid;
  v_fields_json jsonb;
  -- ADM-06: the stored version this call applies, read once
  v_version integer;
  v_kind text;
  v_body jsonb;
  v_tpl_products jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not app.is_admin(p_org) or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- VRT-01: a kit carries its own template part
  -- ADM-06: the current stored version (the platform's own copy, versioned), read once, so a version saved meanwhile
  -- never mixes into this call
  select k.kind, v.version, v.body, v.products
    into v_kind, v_version, v_body, v_tpl_products
    from app.industry_template_keys k
    join lateral (select x.version, x.body, x.products from app.industry_template_versions x
                   where x.key = k.key order by x.version desc limit 1) v on true
   where k.key = p_industry;
  v_kit := case when v_kind = 'kit' then v_body end;
  v_t := case when v_kind = 'kit' then v_body -> 'template' when v_kind = 'template' then v_body end;
  if v_t is null then
    raise exception 'unknown industry template' using errcode = 'P0001', hint = 'template:unknown';
  end if;

  -- one apply at a time per organization, so two at once cannot both add a name
  perform 1 from public.organizations o where o.id = p_org for no key update;

  -- pipeline and stages
  if jsonb_typeof(v_t -> 'pipeline') = 'object' then
    v_name := v_t -> 'pipeline' ->> 'name';
    select p.id into v_pipeline
      from public.pipelines p
     where p.organization_id = p_org and p.deleted_at is null
       and btrim(p.name) = btrim(v_name)
     order by p.position, p.created_at
     limit 1;
    if v_pipeline is null then
      begin
        insert into public.pipelines (organization_id, name, position, is_default, created_by)
        values (
          p_org, v_name,
          coalesce((select max(p.position) + 1 from public.pipelines p where p.organization_id = p_org), 0),
          false, v_uid)
        returning id into v_pipeline;
        v_pipelines := 1;
      exception when sqlstate 'P0001' then
        get stacked diagnostics v_hint = pg_exception_hint;
        if coalesce(v_hint, '') not like 'limit:%' then
          raise;
        end if;
        v_limits := v_limits || v_hint;
      end;
    end if;

    if v_pipeline is not null then
      -- what is missing, in template order: open stages, then a won / lost stage of a kind the pipeline lacks
      select coalesce(jsonb_agg(e.value order by e.n) filter (where e.value ->> 'kind' = 'open'), '[]'::jsonb),
             coalesce(jsonb_agg(e.value order by e.n) filter (where e.value ->> 'kind' <> 'open'), '[]'::jsonb)
        into v_open, v_closed
        from jsonb_array_elements(v_t -> 'pipeline' -> 'stages') with ordinality as e(value, n)
       where not exists (
               select 1 from public.stages s
                where s.organization_id = p_org and s.pipeline_id = v_pipeline
                  and (btrim(s.name) = btrim(e.value ->> 'name')
                       or (e.value ->> 'kind' <> 'open' and s.kind::text = e.value ->> 'kind')));

      if jsonb_array_length(v_open) > 0 then
        select min(s.position) into v_pos from public.stages s
         where s.organization_id = p_org and s.pipeline_id = v_pipeline and s.kind <> 'open';
        if v_pos is not null then
          -- one update for all of them: the won / lost stages (and anything after) move down
          update public.stages s set position = s.position + jsonb_array_length(v_open)
           where s.organization_id = p_org and s.pipeline_id = v_pipeline and s.position >= v_pos;
        else
          select coalesce(max(s.position) + 1, 0) into v_pos from public.stages s
           where s.organization_id = p_org and s.pipeline_id = v_pipeline;
        end if;
        for v_item in select e.value from jsonb_array_elements(v_open) as e loop
          insert into public.stages (organization_id, pipeline_id, name, position, kind, probability, rot_days)
          values (p_org, v_pipeline, v_item ->> 'name', v_pos, 'open',
                  (v_item ->> 'probability')::smallint, (v_item ->> 'rot_days')::integer);
          v_pos := v_pos + 1;
          v_stages := v_stages + 1;
        end loop;
      end if;

      for v_item in select e.value from jsonb_array_elements(v_closed) as e loop
        insert into public.stages (organization_id, pipeline_id, name, position, kind, probability, rot_days)
        values (p_org, v_pipeline, v_item ->> 'name',
                coalesce((select max(s.position) + 1 from public.stages s
                           where s.organization_id = p_org and s.pipeline_id = v_pipeline), 0),
                (v_item ->> 'kind')::public.stage_kind,
                (v_item ->> 'probability')::smallint, (v_item ->> 'rot_days')::integer);
        v_stages := v_stages + 1;
      end loop;
    end if;
  end if;

  -- lead statuses (open), before the first converted / not relevant one
  select coalesce(array_agg(e.value order by e.n), '{}')
    into v_names
    from jsonb_array_elements_text(v_t -> 'statuses') with ordinality as e(value, n)
   where not exists (
           select 1 from public.lead_statuses s
            where s.organization_id = p_org and btrim(s.name) = btrim(e.value));
  if cardinality(v_names) > 0 then
    select min(s.position) into v_pos from public.lead_statuses s
     where s.organization_id = p_org and s.kind <> 'open';
    if v_pos is not null then
      update public.lead_statuses s set position = s.position + cardinality(v_names)
       where s.organization_id = p_org and s.position >= v_pos;
    else
      select coalesce(max(s.position) + 1, 0) into v_pos from public.lead_statuses s where s.organization_id = p_org;
    end if;
    foreach v_name in array v_names loop
      insert into public.lead_statuses (organization_id, name, kind, position, is_default)
      values (p_org, v_name, 'open', v_pos, false);
      v_pos := v_pos + 1;
      v_statuses := v_statuses + 1;
    end loop;
  end if;

  -- lead sources
  for v_name in select e.value from jsonb_array_elements_text(v_t -> 'sources') as e loop
    continue when exists (
      select 1 from public.lead_sources s
       where s.organization_id = p_org and btrim(s.name) = btrim(v_name));
    insert into public.lead_sources (organization_id, name, kind) values (p_org, v_name, 'other');
    v_sources := v_sources + 1;
  end loop;

  -- custom fields (the plan limit per object type is the table's trigger)
  for v_item in select e.value from jsonb_array_elements(v_t -> 'fields') as e loop
    continue when exists (
      select 1 from public.field_definitions f
       where f.organization_id = p_org and f.object_type = v_item ->> 'object_type'
         and (f.key = v_item ->> 'key' or btrim(f.label) = btrim(v_item ->> 'label')));
    begin
      insert into public.field_definitions (organization_id, object_type, key, label, field_type, options, privacy_class, position, created_by)
      values (
        p_org, v_item ->> 'object_type', v_item ->> 'key', v_item ->> 'label', v_item ->> 'field_type',
        v_item -> 'options', v_item ->> 'privacy_class',
        coalesce((select max(f.position) + 1 from public.field_definitions f
                   where f.organization_id = p_org and f.object_type = v_item ->> 'object_type'), 0),
        v_uid);
      v_fields := v_fields + 1;
    exception when sqlstate 'P0001' then
      get stacked diagnostics v_hint = pg_exception_hint;
      if coalesce(v_hint, '') not like 'limit:%' then
        raise;
      end if;
      v_limits := v_limits || v_hint;
    end;
  end loop;

  -- automations, switched off: the business turns on what it wants
  for v_item in select e.value from jsonb_array_elements(v_t -> 'automations') as e loop
    continue when exists (
      select 1 from public.automations a
       where a.organization_id = p_org
         and (a.template_key = 'industry:' || p_industry || ':' || (v_item ->> 'key')
              or btrim(a.name) = btrim(v_item ->> 'name')));
    insert into public.automations
      (organization_id, name, template_key, is_active, entity_type, trigger_type, trigger_config, conditions, actions, created_by)
    values (
      p_org, v_item ->> 'name', 'industry:' || p_industry || ':' || (v_item ->> 'key'), false,
      v_item ->> 'entity_type', v_item ->> 'trigger_type', v_item -> 'trigger_config', '[]'::jsonb,
      v_item -> 'actions', v_uid);
    v_automations := v_automations + 1;
  end loop;

  -- FLD-05 (wave 2): sample products, only with the product catalog in the plan (otherwise none, and no limit is
  -- reported); a name any product of the business has, archived ones too, is skipped; max_products is the table's
  -- quota trigger (products_quota), reported like the other limits. VRT-01: a kit's own products, its punch cards
  -- left for after the meeting types.
  v_has_products := app.org_has_feature(p_org, 'products');
  if v_has_products then
    for v_item in
      select e.value
        from jsonb_array_elements(case when v_kit is not null then v_kit -> 'products'
                                       else v_tpl_products end) as e
       where e.value ->> 'kind' <> 'punch_card'
    loop
      continue when exists (
        select 1 from public.products pr
         where pr.organization_id = p_org and btrim(pr.name) = btrim(v_item ->> 'name'));
      begin
        insert into public.products (organization_id, name, kind, price_agorot, price_includes_vat, vat_kind, billing)
        values (p_org, v_item ->> 'name', v_item ->> 'kind', (v_item ->> 'price_agorot')::bigint, false, 'taxable', v_item ->> 'billing');
        v_products := v_products + 1;
      exception when sqlstate 'P0001' then
        get stacked diagnostics v_hint = pg_exception_hint;
        if coalesce(v_hint, '') not like 'limit:%' then
          raise;
        end if;
        v_limits := v_limits || v_hint;
      end;
    end loop;
  end if;

  if v_kit is not null then
    -- VRT-01: meeting types (CAL-08, every plan); the product link only to an offerable product of the kit's name
    for v_item in select e.value from jsonb_array_elements(v_kit -> 'meeting_types') as e loop
      continue when exists (
        select 1 from public.meeting_types t
         where t.organization_id = p_org and lower(btrim(t.name)) = lower(btrim(v_item ->> 'name')));
      v_id := null;
      if v_has_products and jsonb_typeof(v_item -> 'product') = 'string' then
        select pr.id into v_id from public.products pr
         where pr.organization_id = p_org and btrim(pr.name) = btrim(v_item ->> 'product')
           and pr.is_active and pr.archived_at is null
         order by pr.created_at, pr.id
         limit 1;
      end if;
      begin
        insert into public.meeting_types (organization_id, name, duration_minutes, meeting_format, product_id,
                                          buffer_before_minutes, buffer_after_minutes, color, position)
        values (p_org, v_item ->> 'name', (v_item ->> 'duration_minutes')::integer, v_item ->> 'meeting_format', v_id,
                (v_item ->> 'buffer_before_minutes')::integer, (v_item ->> 'buffer_after_minutes')::integer,
                v_item ->> 'color',
                coalesce((select max(t.position) + 1 from public.meeting_types t where t.organization_id = p_org), 0));
        v_meeting_types := v_meeting_types + 1;
      exception when sqlstate 'P0001' then
        get stacked diagnostics v_hint = pg_exception_hint;
        if coalesce(v_hint, '') <> 'meeting_types:max' then
          raise;
        end if;
        v_limits := v_limits || v_hint;
      end;
    end loop;

    -- punch card products (PKG-01): only with the products flag and the punch_cards key; none and nothing reported otherwise
    if v_has_products and app.org_has_feature(p_org, 'punch_cards') then
      for v_item in select e.value from jsonb_array_elements(v_kit -> 'products') as e where e.value ->> 'kind' = 'punch_card' loop
        continue when exists (
          select 1 from public.products pr
           where pr.organization_id = p_org and btrim(pr.name) = btrim(v_item ->> 'name'));
        v_id := null;
        if jsonb_typeof(v_item -> 'punch' -> 'meeting_type') = 'string' then
          select t.id into v_id from public.meeting_types t
           where t.organization_id = p_org and lower(btrim(t.name)) = lower(btrim(v_item -> 'punch' ->> 'meeting_type'));
        end if;
        begin
          insert into public.products (organization_id, name, kind, price_agorot, price_includes_vat, vat_kind, billing,
                                       punch_entries, punch_validity_count, punch_validity_unit, punch_meeting_type_ids)
          values (p_org, v_item ->> 'name', 'punch_card', (v_item ->> 'price_agorot')::bigint, false, 'taxable', v_item ->> 'billing',
                  (v_item -> 'punch' ->> 'entries')::integer, (v_item -> 'punch' ->> 'validity_count')::integer,
                  v_item -> 'punch' ->> 'validity_unit', case when v_id is null then null else array[v_id] end);
          v_products := v_products + 1;
        exception when sqlstate 'P0001' then
          get stacked diagnostics v_hint = pg_exception_hint;
          if coalesce(v_hint, '') not like 'limit:%' then
            raise;
          end if;
          v_limits := v_limits || v_hint;
        end;
      end loop;
    end if;

    -- message templates (MSG-02, every plan): DRAFT wording with its marker
    for v_item in select e.value from jsonb_array_elements(v_kit -> 'message_templates') as e loop
      continue when exists (
        select 1 from public.message_templates m
         where m.organization_id = p_org and lower(btrim(m.name)) = lower(btrim(v_item ->> 'name')));
      begin
        insert into public.message_templates (organization_id, name, channel, message_type, subject, body, wording_version)
        values (p_org, v_item ->> 'name', v_item ->> 'channel', v_item ->> 'message_type', v_item ->> 'subject',
                v_item ->> 'body', 'kit-v' || v_version);
        v_message_templates := v_message_templates + 1;
      exception when sqlstate 'P0001' then
        get stacked diagnostics v_hint = pg_exception_hint;
        if coalesce(v_hint, '') <> 'message_templates:max' then
          raise;
        end if;
        v_limits := v_limits || v_hint;
      end;
    end loop;

    -- WhatsApp templates (WA-01, every plan)
    for v_item in select e.value from jsonb_array_elements(v_kit -> 'whatsapp_templates') as e loop
      continue when exists (
        select 1 from public.whatsapp_templates w
         where w.organization_id = p_org and lower(btrim(w.name)) = lower(btrim(v_item ->> 'name')));
      begin
        insert into public.whatsapp_templates (organization_id, name, body, position)
        values (p_org, v_item ->> 'name', v_item ->> 'body',
                coalesce((select max(w.position) + 1 from public.whatsapp_templates w where w.organization_id = p_org), 0));
        v_whatsapp_templates := v_whatsapp_templates + 1;
      exception when sqlstate 'P0001' then
        get stacked diagnostics v_hint = pg_exception_hint;
        if coalesce(v_hint, '') <> 'whatsapp_templates:max' then
          raise;
        end if;
        v_limits := v_limits || v_hint;
      end;
    end loop;

    -- one web form, switched off; a custom field the business lacks, has inactive, or of a type public forms never show
    -- (FORM_EXCLUDED_TYPES in src/features/intake/fields.ts) is left out
    if not exists (select 1 from public.forms f
                    where f.organization_id = p_org and btrim(f.name) = btrim(v_kit -> 'form' ->> 'name')) then
      select coalesce(jsonb_agg(jsonb_build_object('key', e.value ->> 'key', 'required', (e.value ->> 'required')::boolean)
                                order by e.n), '[]'::jsonb)
        into v_fields_json
        from jsonb_array_elements(v_kit -> 'form' -> 'fields') with ordinality as e(value, n)
       where e.value ->> 'key' not like 'cf:%'
          or exists (select 1 from public.field_definitions fd
                      where fd.organization_id = p_org and fd.object_type = 'lead' and fd.is_active
                        and fd.field_type not in ('user', 'rich_text', 'duration', 'status', 'record_link', 'file')
                        and 'cf:' || fd.key = e.value ->> 'key');
      begin
        insert into public.forms (organization_id, kind, name, title, intro, submit_label, success_message, fields,
                                  owner_id, is_active, created_by)
        values (p_org, 'form', v_kit -> 'form' ->> 'name', v_kit -> 'form' ->> 'title', v_kit -> 'form' ->> 'intro',
                v_kit -> 'form' ->> 'submit_label', v_kit -> 'form' ->> 'success_message', v_fields_json,
                v_uid, false, v_uid);
        v_forms := 1;
      exception when sqlstate 'P0001' then
        get stacked diagnostics v_hint = pg_exception_hint;
        if coalesce(v_hint, '') not like 'limit:%' then
          raise;
        end if;
        v_limits := v_limits || v_hint;
      end;
    end if;

    -- organization-wide lead views by the kit's status (LST-04's shape: {filters, sort, columns})
    for v_item in select e.value from jsonb_array_elements(v_kit -> 'views') as e loop
      continue when exists (
        select 1 from public.saved_views v
         where v.organization_id = p_org and v.object_type = v_item ->> 'object_type' and v.scope = 'org'
           and btrim(v.name) = btrim(v_item ->> 'name'));
      select s.id into v_id from public.lead_statuses s
       where s.organization_id = p_org and btrim(s.name) = btrim(v_item ->> 'status')
       order by s.position, s.created_at
       limit 1;
      continue when v_id is null;
      insert into public.saved_views (organization_id, object_type, name, config, scope, owner_id)
      values (p_org, v_item ->> 'object_type', v_item ->> 'name',
              jsonb_build_object('filters', jsonb_build_object('status', v_id::text), 'sort', null, 'columns', null),
              'org', v_uid);
      v_views := v_views + 1;
    end loop;
  end if;

  -- ADM-06: which version this business got (every call, complete or cut short by a limit)
  insert into app.industry_template_applications (organization_id, key, version, applied_by, complete)
  values (p_org, p_industry, v_version, v_uid, cardinality(v_limits) = 0);

  -- recorded only when complete: a template that a limit cut short is still offered
  if cardinality(v_limits) = 0 then
    update public.organizations o
       set industry_templates = o.industry_templates || p_industry
     where o.id = p_org and not (p_industry = any (o.industry_templates));
  end if;

  return jsonb_build_object(
    'added', jsonb_build_object(
      'pipelines', v_pipelines, 'stages', v_stages, 'statuses', v_statuses,
      'sources', v_sources, 'fields', v_fields, 'automations', v_automations, 'products', v_products,
      'meeting_types', v_meeting_types, 'message_templates', v_message_templates,
      'whatsapp_templates', v_whatsapp_templates, 'forms', v_forms, 'views', v_views),
    'limits', (select coalesce(jsonb_agg(distinct l), '[]'::jsonb) from unnest(v_limits) as l));
end;
$$;
revoke all on function public.apply_industry_template(uuid, text) from public, anon;
grant execute on function public.apply_industry_template(uuid, text) to authenticated;
