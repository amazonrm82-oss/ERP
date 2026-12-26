-- =============================================================================
-- EXP-03: the monthly file for the accountant: documents, payments and expenses of one month in one Excel file
-- =============================================================================
-- The file is made per request with the user's own session (src/features/expenses/month-export-server.ts): RLS decides
-- every row, as every list export (LST-08). public.log_list_export (020690's body) takes one more object,
-- 'accountant_month', written to the audit log BEFORE any byte (no entry, no file), as entity 'accountant_month' with the
-- format, the row count, the month (YYYY-MM) and the rows per sheet. It needs, beyond the export right (app.can_export), the
-- cost rights (app.can_view_costs: the file carries expenses) and the `expenses` key (hint feature:expenses). The documents
-- and payments sheets are added by the app only while their own keys hold.
-- No statement starts with drop; no row removal. Every statement is safe to run twice.

create or replace function public.log_list_export(
  p_org uuid,
  p_object text,
  p_format text,
  p_rows integer,
  p_scope text,
  p_filters jsonb
) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_table text := case p_object when 'lead' then 'leads' when 'contact' then 'contacts' when 'company' then 'companies'
                                when 'deal' then 'deals' when 'task' then 'tasks' when 'product' then 'products'
                                when 'quote' then 'quotes' when 'document' then 'accounting_documents'
                                when 'payment' then 'payments' when 'accountant_month' then 'accountant_month' end;
  -- LST-09: a money list exists only with its plan key; EXP-03: the accountant's month with the expenses key
  v_feature text := case p_object when 'document' then 'documents' when 'payment' then 'payments'
                                  when 'accountant_month' then 'expenses' end;
  v_month text;
  v_sheets jsonb;
begin
  if not app.can_export(p_org) then
    raise exception 'export is for owners, admins, team managers and members with the export permission' using errcode = '42501';
  end if;
  if v_table is null or p_format not in ('csv', 'xlsx') or p_scope not in ('filtered', 'selected')
     or p_rows is null or p_rows < 0 or p_rows > 1000000 then
    raise exception 'invalid export' using errcode = '22023';
  end if;
  if v_feature is not null and not app.org_has_feature(p_org, v_feature) then
    raise exception 'this list is not in the plan' using errcode = 'P0001', hint = 'feature:' || v_feature;
  end if;

  if p_object = 'accountant_month' then
    -- EXP-03: the file carries expenses, which only the cost rights read; an Excel file of one month
    if not app.can_view_costs(p_org) then
      raise exception 'the accountant''s file is for whoever sees costs' using errcode = '42501';
    end if;
    v_month := case when jsonb_typeof(p_filters -> 'month') = 'string' then p_filters ->> 'month' end;
    if p_format <> 'xlsx' or p_scope <> 'filtered' or v_month is null or v_month !~ '^(20[0-9]{2})-(0[1-9]|1[0-2])$' then
      raise exception 'invalid export' using errcode = '22023';
    end if;
    -- the rows per sheet, whole numbers only
    select coalesce(jsonb_object_agg(s.key, s.value), '{}'::jsonb) into v_sheets
      from jsonb_each(case when jsonb_typeof(p_filters -> 'sheets') = 'object' then p_filters -> 'sheets' else '{}'::jsonb end) s
     where s.key in ('documents', 'payments', 'expenses') and jsonb_typeof(s.value) = 'number'
       and (s.value #>> '{}') ~ '^[0-9]{1,7}$';
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (p_org, auth.uid(), 'export', 'accountant_month', null,
            jsonb_build_object('format', p_format, 'rows', p_rows, 'scope', p_scope, 'month', v_month, 'sheets', v_sheets));
    return;
  end if;

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (
    p_org, auth.uid(), 'export', v_table, null,
    jsonb_build_object('format', p_format, 'rows', p_rows, 'scope', p_scope)
      -- the filters as the list had them, without typed text; left out when they
      -- are not an object or too large to keep
      || case when jsonb_typeof(p_filters) = 'object' and pg_column_size(p_filters) <= 8192
              then jsonb_build_object('filters', app.export_filters(p_filters)) else '{}'::jsonb end
  );
end;
$$;
revoke all on function public.log_list_export(uuid, text, text, integer, text, jsonb) from public, anon;
grant execute on function public.log_list_export(uuid, text, text, integer, text, jsonb) to authenticated, service_role;
