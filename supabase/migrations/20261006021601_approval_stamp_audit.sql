-- =============================================================================
-- RVW-154 ד (weekly review of 1 December 2026; the APR follow-up "the stamp columns add audit noise"):
-- app.audit_row: 021121's body, plus the price-list approval stamps (price_lists and price_list_lines.pricing_changed_by,
-- _role, _at, written only by the server's triggers of 021422/021423) among the keys an update ignores, for those two
-- tables only. A restamp that changes nothing else (a catalog restamp of every line of a product, a list's own stamp)
-- writes no audit entry; an update that changes other columns too logs them without the stamps. Inserts and deletes are
-- unchanged (a deleted row's snapshot still carries its stamps). The approval rules never read the stamps from the log.
-- Safe to run twice: one create or replace, no grant change (the function keeps its 021121 grants).
-- =============================================================================

create or replace function app.audit_row() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_org uuid;
  v_entity uuid;
  v_action text;
  v_changes jsonb := '{}'::jsonb;
  v_key text;
  v_rule uuid;
  v_ignored constant text[] := array['updated_at', 'updated_by', 'stage_entered_at', 'phone_e164', 'last_lead_assigned_at', 'reminded_at', 'score',
                                        -- TAX-02: the bank snapshot of a quote / order (the full account number) never enters the log
                                        'bank_details',
                                        -- ORD-05 PDF versions: the server's stamp of an order's PDF content, like the lead score
                                        'pdf_content_changed_at'];
  -- RVW-154 ד: the server's approval stamps of a price list and its lines (APR, 021422), ignored on update like the lead
  -- score: a restamp alone writes no entry, and a change that also restamps logs only its own columns
  v_stamps constant text[] := array['pricing_changed_by', 'pricing_changed_role', 'pricing_changed_at'];
begin
  if tg_op <> 'INSERT' then v_old := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then v_new := to_jsonb(new); end if;

  if tg_table_name = 'organizations' then
    v_org := coalesce(v_new ->> 'id', v_old ->> 'id')::uuid;
  else
    v_org := coalesce(v_new ->> 'organization_id', v_old ->> 'organization_id')::uuid;
  end if;
  v_entity := nullif(coalesce(v_new ->> 'id', v_old ->> 'id'), '')::uuid;

  if tg_op = 'INSERT' then
    v_action := 'insert';
  elsif tg_op = 'DELETE' then
    -- nothing to attach the entry to when the organization itself is going away
    if not app.org_exists(v_org) then
      return null;
    end if;
    v_action := 'delete';
    -- TAX-02: the bank snapshot (the full account number) never enters the log, a deleted row's included
    v_changes := v_old - 'bank_details';
  else
    for v_key in select jsonb_object_keys(v_new) loop
      if v_key <> all (v_ignored)
         and not (tg_table_name in ('price_lists', 'price_list_lines') and v_key = any (v_stamps))
         and (v_new -> v_key) is distinct from (v_old -> v_key) then
        v_changes := v_changes || jsonb_build_object(
          v_key, jsonb_build_object('old', v_old -> v_key, 'new', v_new -> v_key));
      end if;
    end loop;
    if v_changes = '{}'::jsonb then
      return null;
    end if;
    v_action := case
      when v_changes ? 'deleted_at' and (v_new ->> 'deleted_at') is not null then 'trash'
      when v_changes ? 'deleted_at' then 'restore'
      else 'update'
    end;
  end if;

  -- PRM-01: an insert or update an automation made names the rule, as it is named now (kept in the
  -- entry, never looked up again); a delete's entry carries no name. The rule comes from
  -- app.automation_rule_runs, written only by app.execute_automation for this transaction (no row
  -- when its slot was held by another transaction), and only a rule of this entry's business
  -- counts. A plain value, not an {old, new} pair, so lists show it as context.
  if tg_op <> 'DELETE' then
    select r.rule_id into v_rule from app.automation_rule_runs r
     where r.slot = (txid_current() % 65536)::integer and r.txid = txid_current()
       and r.organization_id = v_org and r.rule_id is not null;
    if v_rule is not null then
      v_changes := v_changes || jsonb_build_object('automation', jsonb_build_object(
        'id', v_rule,
        'name', (select a.name from public.automations a where a.id = v_rule and a.organization_id = v_org)));
    end if;
  end if;

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (v_org, auth.uid(), v_action, tg_table_name, v_entity, v_changes);
  return null;
end;
$$;

