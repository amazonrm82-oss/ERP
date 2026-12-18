-- =============================================================================
-- AUT-15 follow-up, owner's answer (795) ג (18 December 2026): an automation condition on a SENSITIVE custom field
-- (field_definitions.privacy_class = 'sensitive', PRK-01) is added or changed only by an owner or an admin of the
-- business, and the run log never shows such a field's value
-- =============================================================================
-- * A person's write of a rule (trigger automations_conditions_check, invoker, current_user = 'authenticated') whose
--   conditions, or any flow step's conditions (a branch section, an until-wait), hold a NEW or CHANGED cf leaf (one the
--   rule did not already hold, exact JSON equality, AUT-15's rule) naming a field that is sensitive NOW is refused unless
--   app.membership_role(org) is owner or admin (P0001, hint automation:sensitive_condition). Never a support session (no
--   membership role), a manager, a member or a PRM-01 manage_automations grantee. A leaf the rule already held stays
--   saveable by anyone who may edit the rule, also when its field became sensitive later. AUT-15's own check
--   (hint automation:conditions) is judged first, so a leaf that does not fit its field still answers that hint.
--   app.automation_cf_sensitive_problem is INVOKER, so field_definitions is read under the person's own RLS, as
--   app.automation_cf_conditions_problem reads it. public.automation_version_restore is INVOKER and updates the rule as
--   the person, so a restore that brings back a sensitive leaf the current rule does not hold is judged by the same
--   trigger; a copy of a rule is an ordinary insert. Server writers (apply_industry_template's platform automation
--   templates, definer) are not judged, as before (their conditions are the platform's; no template holds a cf leaf).
-- * The run log: the engine logs a condition only as held or not (a run that does not hold is not logged at all; a branch
--   step logs its section number, an until-wait 'held' or its deadline), never a value. One place held a record value:
--   public.automation_runs.event_facts, where a field_changed trigger keeps the watched field's value for AUT-06's retry
--   (a custom field's too, a sensitive one included), readable by the run log's readers through the table-wide select
--   grant. No screen reads it; the client select grant is now column by column without event_facts (server only, as
--   CLAUDE.md always described it). A new automation_runs column needs its own select grant.
-- * Message and task text: an automation fills only {{name}} (the record's built-in name) into a task, notice, deal, note
--   or quote title; its email and SMS steps send templates whose merge fields are the closed list
--   app.message_merge_fields() (no custom field); its webhook body is ids and codes. So no custom field value, sensitive or
--   not, reaches such text today; database test 492 proves it.
-- Redefined: app.automations_conditions_check (021513's body plus two calls). New: app.automation_cf_sensitive_problem.
-- Grants: public.automation_runs select becomes column by column for authenticated (every column but event_facts).
-- No statement starts with drop; no row is removed or rewritten. Safe to run twice.

-- AUT-15 / (795) ג: whether a list of conditions holds a NEW custom field leaf (not in p_old) on a sensitive field while
-- the caller is not an owner or an admin of the business. INVOKER: field_definitions is read under the person's RLS.
create or replace function app.automation_cf_sensitive_problem(p_org uuid, p_entity text, p_conditions jsonb, p_old jsonb)
returns boolean
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_leaf jsonb;
  v_on text;
  v_type text;
begin
  if coalesce(app.membership_role(p_org) in ('owner', 'admin'), false) then
    return false;
  end if;
  for v_leaf in select * from app.automation_cf_leaves(p_conditions) loop
    -- exact equality, as app.automation_cf_conditions_problem: a stored leaf stays saveable
    continue when jsonb_typeof(p_old) = 'array' and exists (select 1 from jsonb_array_elements(p_old) o where o = v_leaf);
    v_on := v_leaf ->> 'on';
    v_type := case
      when v_on is null and p_entity in ('lead', 'contact', 'company', 'deal') then p_entity
      when p_entity = 'contact' and v_on = 'company' then v_on
      when p_entity = 'deal' and v_on in ('contact', 'company') then v_on
      when p_entity = 'task' and v_on in ('lead', 'contact', 'company', 'deal') then v_on
    end;
    continue when v_type is null;
    if exists (select 1 from public.field_definitions f
                where f.organization_id = p_org and f.object_type = v_type and f.key = substr(v_leaf ->> 'field', 4)
                  and f.privacy_class = 'sensitive') then
      return true;
    end if;
  end loop;
  return false;
end;
$$;
revoke all on function app.automation_cf_sensitive_problem(uuid, text, jsonb, jsonb) from public, anon, authenticated, service_role;
-- the person's write check runs as the person (automations_conditions_check is invoker)
grant execute on function app.automation_cf_sensitive_problem(uuid, text, jsonb, jsonb) to authenticated;

-- a person's write (a browser session): the conditions must have a shape the engine knows (020785), (733) ב an
-- "answered" item only where it can hold, (AUT-15) a new or changed custom field leaf must name a field the rule can
-- test with an operator and a value that fit it, and (795) ג a new or changed leaf on a sensitive field is an owner's or
-- an admin's; in the rule's conditions and in its flow steps' conditions
create or replace function app.automations_conditions_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_step jsonb;
  v_old jsonb := '[]'::jsonb; -- 021513: the cf leaves the rule already held (conditions and every flow step)
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.entity_type = old.entity_type then
    select coalesce(jsonb_agg(x), '[]'::jsonb) into v_old
      from (select app.automation_cf_leaves(old.conditions) x
            union all
            select app.automation_cf_leaves(a -> 'conditions')
              from jsonb_array_elements(case when jsonb_typeof(old.actions) = 'array' then old.actions else '[]'::jsonb end) a
             where jsonb_typeof(a) = 'object') t;
  end if;
  if tg_op = 'INSERT' or new.conditions is distinct from old.conditions then
    if not app.automation_conditions_ok(new.conditions) then
      raise exception 'the automation conditions are not valid'
        using errcode = '22023', hint = 'automation:conditions';
    end if;
    -- 021488 (owner (733) ב)
    if app.automation_answered_misplaced(new.entity_type, new.conditions) then
      raise exception 'the automation conditions are not valid'
        using errcode = '22023', hint = 'automation:conditions';
    end if;
    -- 021513 (AUT-15)
    if app.automation_cf_conditions_problem(new.organization_id, new.entity_type, new.conditions, v_old) then
      raise exception 'the automation conditions are not valid'
        using errcode = '22023', hint = 'automation:conditions';
    end if;
    -- 021529 (owner (795) ג)
    if app.automation_cf_sensitive_problem(new.organization_id, new.entity_type, new.conditions, v_old) then
      raise exception 'only owners and admins add a condition on a sensitive field'
        using errcode = 'P0001', hint = 'automation:sensitive_condition';
    end if;
  end if;
  -- 021488 (owner (733) ב): a branch's or an until-wait's conditions; a flow step the rule already held unchanged (with the
  -- same record type) is not judged again, so a stored rule stays saveable for other edits
  if (tg_op = 'INSERT' or new.actions is distinct from old.actions) and jsonb_typeof(new.actions) = 'array' then
    for v_step in select a from jsonb_array_elements(new.actions) a
                   where jsonb_typeof(a) = 'object' and jsonb_typeof(a -> 'conditions') = 'array' loop
      continue when tg_op = 'UPDATE' and new.entity_type = old.entity_type and jsonb_typeof(old.actions) = 'array'
                    and exists (select 1 from jsonb_array_elements(old.actions) o where o = v_step);
      if app.automation_answered_misplaced(new.entity_type, v_step -> 'conditions') then
        raise exception 'the automation conditions are not valid'
          using errcode = '22023', hint = 'automation:conditions';
      end if;
      -- 021513 (AUT-15)
      if app.automation_cf_conditions_problem(new.organization_id, new.entity_type, v_step -> 'conditions', v_old) then
        raise exception 'the automation conditions are not valid'
          using errcode = '22023', hint = 'automation:conditions';
      end if;
      -- 021529 (owner (795) ג)
      if app.automation_cf_sensitive_problem(new.organization_id, new.entity_type, v_step -> 'conditions', v_old) then
        raise exception 'only owners and admins add a condition on a sensitive field'
          using errcode = 'P0001', hint = 'automation:sensitive_condition';
      end if;
    end loop;
  end if;
  return new;
end;
$$;
revoke all on function app.automations_conditions_check() from public, anon;
grant execute on function app.automations_conditions_check() to authenticated;

create or replace trigger automations_conditions_check before insert or update of conditions, actions on public.automations
  for each row execute function app.automations_conditions_check();

-- (795) ג: the run log's readers never read the facts a run saw (a field_changed trigger keeps the watched field's value
-- there, a sensitive custom field's too); the select grant becomes column by column without event_facts
do $$
declare
  v_cols text;
begin
  if has_column_privilege('authenticated', 'public.automation_runs', 'event_facts', 'select') then
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into v_cols
      from pg_attribute a
     where a.attrelid = 'public.automation_runs'::regclass and a.attnum > 0 and not a.attisdropped
       and a.attname <> 'event_facts';
    revoke select on public.automation_runs from authenticated;
    execute format('grant select (%s) on public.automation_runs to authenticated', v_cols);
  end if;
end;
$$;
