-- Owner answer (815) ב, 21 December 2026: values an AI step wrote into a field that is later marked sensitive stay
-- (a mark is information, not a right), but owners and admins see how many there are in the field's settings, "AI כתב N
-- ערכים בשדה הזה", and may clear them with "ניקוי ערכי AI" after a confirmation: counts only, never the values; one audit
-- entry with the number; only values whose source is AI, never one a person changed after. Since 021530 an AI step never
-- writes a sensitive field (app.ai_step_judge, app.automations_ai_step_check), so nothing new is added after the mark.
--
-- The rule (app.ai_field_value_from_ai): a record's current value of the field counts as AI's only while the LATEST audit
-- entry of that record that changed the field's key (custom_fields' old and new values of the key differ; app.audit_row
-- keeps the whole custom_fields in {old, new}) is an AI step's entry (changes ? 'ai_step', stamped only by trigger
-- audit_log_ai_step for a running ai.step job of that record, never by a client: audit_log has no client writes) AND the
-- value that entry wrote equals the current value. Any later change of the key (a person, an import, a set_field
-- automation, a merge pick) makes it not AI's. A value AI-05 proposed and a person applied (applyExtractedFieldsAction) is a
-- person's edit through the ordinary update, with no reliable mark, so it never counts. An insert's entry carries no
-- custom_fields, so a value a record was created with never counts. Erased entries ({"erased": true}) belong to purged
-- records only. Each record's entries are read through audit_log_entity_idx (organization_id, entity_type, entity_id).
--
-- Bounds (the hosted authenticated role has an 8 s statement timeout): the count walks at most 1,000 records of the field's
-- type holding the key a call (app.ai_field_values_count_batch; the answer says `more`, the screen "לפחות N"), the clear at
-- most 500 from p_after a call (app.ai_field_values_clear_batch; `more` and the next cursor). AI steps write leads, contacts and deals only,
-- so a company field answers 0.
--
-- public.ai_field_values_count(org, field): owners/admins (app.is_admin: support sessions and sessions without a required
-- second step get no role); {allowed:false} otherwise; counts only. Works also in a read-only business.
-- public.ai_field_values_clear(org, field, after): owners/admins of a writable business (42501 / hint org:read_only); only a
-- field marked sensitive now (hint ai_values:not_sensitive). Each candidate record is locked FOR NO KEY UPDATE and judged
-- again; its value is removed (custom_fields - key) through the ordinary update as the server (definer: no person-only rule
-- such as read-only applies; a read-only field's AI value is cleared too, the owner's cleanup is the point), under
-- app.automation_running = 'on' so the outbox marks it an automation's change and no automation reacts. Each record keeps
-- its ordinary per-record audit entry (app.audit_row, actor = the person who cleared); ONE entry action ai_values_cleared on
-- the field (entity field_definitions) holds the field id and the count only, never a value or a record id. Nothing
-- written when nothing was cleared.
--
-- No statement starts with drop; no row is deleted. Safe to run twice.

create or replace function app.ai_field_value_from_ai(p_org uuid, p_table text, p_record uuid, p_key text, p_value jsonb)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((
    select (a.changes ? 'ai_step') and (a.changes -> 'custom_fields' -> 'new' -> p_key) = p_value
      from public.audit_log a
     where a.organization_id = p_org and a.entity_type = p_table and a.entity_id = p_record
       and a.action <> 'delete'
       and a.changes ? 'custom_fields'
       and (a.changes -> 'custom_fields' -> 'new' -> p_key) is distinct from (a.changes -> 'custom_fields' -> 'old' -> p_key)
     order by a.id desc
     limit 1), false)
$$;
revoke all on function app.ai_field_value_from_ai(uuid, text, uuid, text, jsonb) from public, anon, authenticated, service_role;

-- The batch sizes (a transaction may only lower them through app.ai_field_values_batch; tests do)
create or replace function app.ai_field_values_count_batch() returns integer
language sql stable
set search_path = ''
as $$
  select least(greatest(coalesce(nullif(current_setting('app.ai_field_values_batch', true), '')::integer, 1000), 1), 1000)
$$;
revoke all on function app.ai_field_values_count_batch() from public, anon, authenticated, service_role;

create or replace function app.ai_field_values_clear_batch() returns integer
language sql stable
set search_path = ''
as $$
  select least(greatest(coalesce(nullif(current_setting('app.ai_field_values_batch', true), '')::integer, 500), 1), 500)
$$;
revoke all on function app.ai_field_values_clear_batch() from public, anon, authenticated, service_role;

create or replace function public.ai_field_values_count(p_org uuid, p_field uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_def public.field_definitions%rowtype;
  v_table text;
  v_batch integer := app.ai_field_values_count_batch();
  v_count integer := 0;
  v_seen integer := 0;
  v_row record;
begin
  if p_org is null or p_field is null or not app.is_admin(p_org) then
    return jsonb_build_object('allowed', false);
  end if;
  select * into v_def from public.field_definitions f where f.organization_id = p_org and f.id = p_field;
  if v_def.id is null or v_def.privacy_class is distinct from 'sensitive' or v_def.object_type not in ('lead', 'contact', 'deal') then
    return jsonb_build_object('allowed', true, 'sensitive', coalesce(v_def.privacy_class = 'sensitive', false),
                              'count', 0, 'more', false);
  end if;
  v_table := case v_def.object_type when 'lead' then 'leads' when 'contact' then 'contacts' else 'deals' end;
  for v_row in execute format(
    'select r.id, r.custom_fields -> $1 as value from public.%I r
      where r.organization_id = $2 and r.custom_fields ? $1 and jsonb_typeof(r.custom_fields -> $1) <> ''null''
      order by r.id limit $3', v_table)
    using v_def.key, p_org, v_batch + 1 loop
    v_seen := v_seen + 1;
    exit when v_seen > v_batch;
    if app.ai_field_value_from_ai(p_org, v_table, v_row.id, v_def.key, v_row.value) then
      v_count := v_count + 1;
    end if;
  end loop;
  return jsonb_build_object('allowed', true, 'sensitive', true, 'count', v_count, 'more', v_seen > v_batch);
end;
$$;
revoke all on function public.ai_field_values_count(uuid, uuid) from public, anon;
grant execute on function public.ai_field_values_count(uuid, uuid) to authenticated;

create or replace function public.ai_field_values_clear(p_org uuid, p_field uuid, p_after uuid default null) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_def public.field_definitions%rowtype;
  v_table text;
  v_batch integer := app.ai_field_values_clear_batch();
  v_cleared integer := 0;
  v_seen integer := 0;
  v_last uuid;
  v_row record;
  v_value jsonb;
  v_prev text := coalesce(current_setting('app.automation_running', true), '');
begin
  if p_org is null or p_field is null or not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'business is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  -- the field is held against a concurrent change of its mark while it is cleared
  select * into v_def from public.field_definitions f where f.organization_id = p_org and f.id = p_field for share;
  if v_def.id is null or v_def.privacy_class is distinct from 'sensitive' then
    raise exception 'field is not marked sensitive' using errcode = 'P0001', hint = 'ai_values:not_sensitive';
  end if;
  if v_def.object_type not in ('lead', 'contact', 'deal') then
    return jsonb_build_object('cleared', 0, 'more', false);
  end if;
  v_table := case v_def.object_type when 'lead' then 'leads' when 'contact' then 'contacts' else 'deals' end;

  perform set_config('app.automation_running', 'on', true);
  for v_row in execute format(
    'select r.id from public.%I r
      where r.organization_id = $2 and r.custom_fields ? $1 and jsonb_typeof(r.custom_fields -> $1) <> ''null''
        and ($3::uuid is null or r.id > $3)
      order by r.id limit $4', v_table)
    using v_def.key, p_org, p_after, v_batch + 1 loop
    v_seen := v_seen + 1;
    exit when v_seen > v_batch;
    v_last := v_row.id;
    -- judged again under the record's lock
    execute format('select r.custom_fields -> $1 from public.%I r where r.organization_id = $2 and r.id = $3 for no key update', v_table)
      into v_value using v_def.key, p_org, v_row.id;
    continue when v_value is null or jsonb_typeof(v_value) = 'null';
    continue when not app.ai_field_value_from_ai(p_org, v_table, v_row.id, v_def.key, v_value);
    execute format('update public.%I set custom_fields = custom_fields - $1 where organization_id = $2 and id = $3', v_table)
      using v_def.key, p_org, v_row.id;
    v_cleared := v_cleared + 1;
  end loop;
  perform set_config('app.automation_running', v_prev, true);

  if v_cleared > 0 then
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (p_org, auth.uid(), 'ai_values_cleared', 'field_definitions', p_field, jsonb_build_object('count', v_cleared));
  end if;
  return jsonb_build_object('cleared', v_cleared, 'more', v_seen > v_batch,
                            'next_after', case when v_seen > v_batch then v_last end);
end;
$$;
revoke all on function public.ai_field_values_clear(uuid, uuid, uuid) from public, anon;
grant execute on function public.ai_field_values_clear(uuid, uuid, uuid) to authenticated;
