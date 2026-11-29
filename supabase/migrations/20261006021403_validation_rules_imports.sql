-- =============================================================================
-- FLD-11: validation rules also judge the rows of an import (owner, 29 November 2026, answer (534) ב)
-- =============================================================================
-- 021397 left an import out of the rules (lead's interim choice (534) א): an insert tagged with the person's own running
-- import job (app.validation_import_insert_running) and an update-mode import's update (app.import_write_running) were not
-- judged, an accepted risk. Answer (534) ב: the rules hold for an import too, and a row a rule refuses is reported in the
-- job's list of errors, with the business's own text, without failing the rest of its chunk.
--
-- * app.validation_rules_for_write (021397's body) no longer answers nothing for an update-mode import's update; its third
--   argument (p_update) stays, unused, so the signature and the trigger's call stay as they were.
-- * app.validation_rules_enforce (021397's body) no longer lets an insert of the person's own running import pass. So every
--   person's write (current_user = 'authenticated') is judged, an import's included; server writes stay unjudged as before.
-- * app.validation_import_insert_running has no caller now: it stays defined (no statement drops) with no grant.
-- * Answer (535) א is unchanged: only a change that makes a rule hold is refused, so an update-mode import may still change
--   a record that already breaks a rule, as long as its change is not what makes the rule hold.
-- * The app (src/features/imports/server.ts): a rule's refusal is P0001 with hint validation_rule:blocked. A chunk's insert
--   that a rule refuses is no longer taken for a plan limit (which stops the import): the chunk is sent again one row per
--   request (each request is its own statement, so a refused row leaves the others written), and the refused row is reported
--   failed with the rule's message (dbErrorMessage shows the detail). An update-mode import already writes one row per
--   request. A company a contacts import creates by name is refused the same way: that row is imported without the company
--   and says why. The preview (a dry run) does not ask the rules: it writes nothing, so it cannot meet them.
-- Every statement is safe to run twice; no statement deletes.

-- the rules a person's write is judged by: 021397's body without the update-mode import's exemption
create or replace function app.validation_rules_for_write(p_org uuid, p_type text, p_update boolean)
returns table (id uuid, conditions jsonb, message text)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_org is null or not app.is_member(p_org) then
    return;
  end if;
  if not coalesce(app.org_has_feature(p_org, 'validation_rules'), false) then
    return;
  end if;
  -- FLD-11 (534) ב: an update-mode import's update is judged like any person's update (p_update is kept, unused)
  return query
    select r.id, r.conditions, r.message
      from public.validation_rules r
     where r.organization_id = p_org and r.object_type = p_type and r.is_active
       and not exists (
         select 1 from jsonb_array_elements(r.conditions) c
          where (c ->> 'field') not like 'builtin:%'
            and not exists (select 1 from public.field_definitions d
                             where d.organization_id = p_org and d.object_type = p_type
                               and d.key = c ->> 'field' and d.is_active))
     order by r.created_at, r.id;
end;
$$;
revoke all on function app.validation_rules_for_write(uuid, text, boolean) from public, anon;
grant execute on function app.validation_rules_for_write(uuid, text, boolean) to authenticated;

-- no caller since (534) ב
revoke all on function app.validation_import_insert_running(uuid, text, uuid) from public, anon, authenticated, service_role;

-- security invoker on purpose: current_user tells a person's write ('authenticated') from a server write.
-- 021397's body without the import insert's exemption.
create or replace function app.validation_rules_enforce() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_type text;
  v_rules jsonb;
  v_new jsonb;
  v_old jsonb;
  v_rule jsonb;
  v_rule_id uuid;
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  v_type := case tg_table_name
              when 'leads' then 'lead'
              when 'contacts' then 'contact'
              when 'companies' then 'company'
              when 'deals' then 'deal'
            end;
  if v_type is null then
    return new;
  end if;
  -- the rules first: a business with none (or without the key) builds nothing more
  select jsonb_agg(jsonb_build_object('id', r.id, 'conditions', r.conditions, 'message', r.message))
    into v_rules
    from app.validation_rules_for_write(new.organization_id, v_type, tg_op = 'UPDATE') r;
  if v_rules is null then
    return new;
  end if;
  -- FLD-11 (534) ב: a row of the person's own running import is judged too (the app reports it in the job's errors)
  if tg_op = 'UPDATE' then
    v_old := app.validation_values(v_type, to_jsonb(old));
  end if;
  v_new := app.validation_values(v_type, to_jsonb(new));
  for v_rule in select e from jsonb_array_elements(v_rules) e loop
    if app.validation_conditions_hold(v_rule -> 'conditions', v_new)
       and (tg_op = 'INSERT' or not app.validation_conditions_hold(v_rule -> 'conditions', v_old)) then
      v_rule_id := (v_rule ->> 'id')::uuid;
      -- OPS-05: the message names the rule by id only and the hint is one static code; the business's own text (its
      -- configuration, never a record's value) travels in the detail for the app to show
      raise exception 'validation rule % refused the save', v_rule_id
        using errcode = 'P0001', hint = 'validation_rule:blocked', detail = v_rule ->> 'message';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function app.validation_rules_enforce() from public, anon;
grant execute on function app.validation_rules_enforce() to authenticated;
