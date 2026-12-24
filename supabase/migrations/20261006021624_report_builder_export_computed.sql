-- RPT-04 completions (backlog "השלמות גלים 1-4", item 8): computed fields in the report builder, and the export of a saved
-- report built in it.
--
-- (1) app.report_builder_field: 021411's body plus two field types of FLD-12, offered as NUMBERS (sum, average, median and
--     the number filter; never a group, a formula's value is a number of many values):
--     * formula: the record's STORED formula value (public.stored_formula_values, owner (542) ב), current only (not stale,
--       of the type's current generation, and for a formula that reads today() worked out on the business's today), else
--       empty. Read by a scalar subquery inside the invoker run, so the table's own select policy decides: whoever reads
--       the record reads its stored value (the rule of public.stored_formulas / app.stored_formula_of), and the outer query
--       already holds only records the viewer reads. Money when the formula's format is currency (stored in agorot).
--     * rollup: the record's STORED business-wide figure (public.stored_rollup_values, owner (543) ב), current only, read the
--       same way: its select policy gives it only to a viewer who sees every record of the business (reads_all, the rule of
--       public.stored_rollups / app.stored_rollup_of); for anyone else every value reads empty, so a sum is 0 and an average
--       empty, and the screen says so. Only a roll-up of the closed list app.computed_rollups(type); money for its money
--       kinds.
--     Every lookup is on a uuid column with a leakproof `=` (lead_id / contact_id / company_id / deal_id, each unique per
--     business) and the field key is quoted (%L) after the key check, so nothing the caller sends reaches the SQL as text.
--     A running number (autonumber) stays out: summing or averaging it means nothing.
-- (2) public.custom_report_export_log(org, report, rows, format): the audit entry of a saved report's CSV or Excel file,
--     written before the file is handed over (IMP-02's rule: no entry, no file). Definer (audit_log has no client grant):
--     a member with the export right (app.can_export, the reports' export rule), the plan flag custom_reports, and a report
--     of the business the caller reads (custom_reports_select's rule, written out here; keep the two in step). One entry,
--     action 'export', entity custom_reports with the report's id, {kind: custom_report, rows, format}. A PDF is not
--     offered for a builder report.
--
-- Every statement is safe to run twice. No drops, no row removal.

create or replace function app.report_builder_field(p_org uuid, p_object text, p_key text)
returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_row record;
  v_key text;
  v_type text;
  v_computed jsonb;
  v_ref text;
  v_column text;
  v_today date;
  v_rollup text;
begin
  if p_key is null then
    return null;
  end if;
  select b.* into v_row from app.report_builder_builtin(p_object) b where b.key = p_key;
  if found then
    return jsonb_build_object('key', p_key, 'expr', v_row.expr, 'kind', v_row.kind, 'plain', v_row.plain, 'can_group', v_row.can_group,
      'can_sum', v_row.can_sum, 'money', v_row.money, 'label', v_row.label, 'ord', v_row.ord);
  end if;
  if left(p_key, 3) <> 'cf:' or not coalesce((select o.has_custom from app.report_builder_object(p_object) o), false) then
    return null;
  end if;
  v_key := substr(p_key, 4);
  if v_key !~ '^[a-z][a-z0-9_]{0,39}$' then
    return null;
  end if;
  select f.field_type, f.computed into v_type, v_computed
    from public.field_definitions f
   where f.organization_id = p_org and f.object_type = p_object and f.key = v_key and f.is_active;
  if v_type is null then
    return null;
  end if;
  v_ref := format('(t.custom_fields ->> %L)', v_key);
  if v_type in ('text', 'long_text', 'phone', 'email', 'url', 'address', 'il_id', 'il_company_id') then
    return jsonb_build_object('key', p_key, 'expr', v_ref, 'kind', 'text', 'plain', true, 'can_group', false, 'can_sum', false, 'money', false);
  elsif v_type in ('number', 'currency', 'percent', 'rating', 'duration') then
    return jsonb_build_object('key', p_key,
      'expr', format('(case when jsonb_typeof(t.custom_fields -> %L) = ''number'' then (t.custom_fields ->> %L)::numeric end)', v_key, v_key),
      'kind', 'number', 'plain', true, 'can_group', false, 'can_sum', true, 'money', v_type = 'currency');
  elsif v_type in ('select', 'status') then
    return jsonb_build_object('key', p_key, 'expr', v_ref, 'kind', 'select', 'plain', true, 'can_group', true, 'can_sum', false, 'money', false);
  elsif v_type = 'user' then
    return jsonb_build_object('key', p_key, 'expr', v_ref, 'kind', 'user', 'plain', true, 'can_group', true, 'can_sum', false, 'money', false,
      'label', '(select x.full_name from public.profiles x where x.id::text = %1$s)');
  elsif v_type = 'checkbox' then
    return jsonb_build_object('key', p_key, 'expr', format('coalesce((t.custom_fields -> %L) = ''true''::jsonb, false)', v_key),
      'kind', 'checkbox', 'plain', true, 'can_group', true, 'can_sum', false, 'money', false);
  elsif v_type = 'date' then
    return jsonb_build_object('key', p_key,
      -- a stored value that is not a real day (server or old data, "2026-02-31") reads as empty, never breaks the report
      'expr', format('app.report_builder_date(t.custom_fields ->> %L)', v_key),
      'kind', 'day', 'plain', true, 'can_group', true, 'can_sum', false, 'money', false);
  elsif v_type in ('formula', 'rollup') then
    -- the stored values' subject column of the object (only the four objects with custom fields reach here)
    v_column := case p_object when 'lead' then 'lead_id' when 'contact' then 'contact_id' when 'company' then 'company_id'
                              when 'deal' then 'deal_id' end;
    if v_column is null or jsonb_typeof(v_computed) is distinct from 'object' then
      return null;
    end if;
    if v_type = 'formula' then
      if v_computed ->> 'kind' is distinct from 'formula' then
        return null;
      end if;
      -- the business's today, as app.computed_today works it out (a formula reading today() is current only that day)
      select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_today from public.organizations o where o.id = p_org;
      v_today := coalesce(v_today, (now() at time zone 'Asia/Jerusalem')::date);
      return jsonb_build_object('key', p_key,
        'expr', format(
          '(select case when jsonb_typeof(s.fields -> %1$L) = ''number'' then (s.fields ->> %1$L)::numeric end '
          || 'from public.stored_formula_values s join public.computed_field_states st '
          || 'on st.organization_id = s.organization_id and st.object_type = s.object_type '
          || 'where s.organization_id = t.organization_id and s.%2$I = t.id and s.stale_since is null and s.generation = st.generation '
          || 'and (not st.uses_today or s.computed_on = %3$L::date))',
          v_key, v_column, v_today),
        'kind', 'number', 'plain', true, 'can_group', false, 'can_sum', true,
        'money', v_computed ->> 'format' = 'currency', 'computed', 'formula');
    end if;
    -- a roll-up of the closed list only
    v_rollup := app.computed_rollups(p_object) ->> (v_computed ->> 'rollup');
    if v_computed ->> 'kind' is distinct from 'rollup' or v_rollup is null then
      return null;
    end if;
    return jsonb_build_object('key', p_key,
      'expr', format(
        '(select case when jsonb_typeof(s.fields -> %1$L) = ''number'' then (s.fields ->> %1$L)::numeric end '
        || 'from public.stored_rollup_values s join public.computed_field_states st '
        || 'on st.organization_id = s.organization_id and st.object_type = s.object_type '
        || 'where s.organization_id = t.organization_id and s.%2$I = t.id and s.stale_since is null and s.generation = st.generation)',
        v_key, v_column),
      'kind', 'number', 'plain', true, 'can_group', false, 'can_sum', true, 'money', v_rollup = 'money', 'computed', 'rollup');
  end if;
  return null;
end;
$$;
revoke all on function app.report_builder_field(uuid, text, text) from public, anon;
grant execute on function app.report_builder_field(uuid, text, text) to authenticated;

-- ----------------------------------------------------------------------------
-- The audit entry of a saved report's file
-- ----------------------------------------------------------------------------
create or replace function public.custom_report_export_log(p_org uuid, p_report uuid, p_rows integer, p_format text default 'csv')
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if p_org is null or not app.is_member(p_org) then
    raise exception 'not a member of this business' using errcode = '42501';
  end if;
  if not app.can_export(p_org) then
    raise exception 'export is for owners, admins, team managers and members with the export permission' using errcode = '42501';
  end if;
  if not app.org_has_feature(p_org, 'custom_reports') then
    raise exception 'custom reports are not in this plan' using errcode = 'P0001', hint = 'feature:custom_reports';
  end if;
  -- the report must be one the caller reads (custom_reports_select's rule; keep in step)
  if p_report is null or not exists (
       select 1 from public.custom_reports r
        where r.organization_id = p_org and r.id = p_report
          and (app.is_admin(p_org)
               or app.role_in(p_org)::text = any (r.shared_roles)
               or exists (select 1 from public.dashboard_widgets w
                            join public.dashboards d on d.organization_id = w.organization_id and d.id = w.dashboard_id
                           where w.organization_id = r.organization_id and w.report_id = r.id
                             and app.role_in(p_org)::text = any (d.shared_roles)))) then
    raise exception 'no such report' using errcode = '42501';
  end if;
  if p_rows is null or p_rows < 0 or p_rows > 10000000 then
    raise exception 'invalid export' using errcode = '22023';
  end if;
  if p_format is null or p_format not in ('csv', 'xlsx') then
    raise exception 'invalid export' using errcode = '22023';
  end if;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'export', 'custom_reports', p_report,
          jsonb_build_object('kind', 'custom_report', 'rows', p_rows, 'format', p_format));
end;
$$;
revoke all on function public.custom_report_export_log(uuid, uuid, integer, text) from public, anon;
grant execute on function public.custom_report_export_log(uuid, uuid, integer, text) to authenticated;
