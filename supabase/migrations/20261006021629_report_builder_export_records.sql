-- RPT-04 export, owner answers (853) ב and (855) ב (backlog "השלמות גלים 1-4", item 8א).
--
-- (853) ב: the file of a saved builder report carries, beside the summary table, the RECORDS behind it: the same object, the
--     same filter tree and the same period the run applies (app.report_builder_compile, unchanged), read with the caller's
--     own rights. CSV = two files in a ZIP, Excel = two sheets. At most 10,000 records; past that no file is made.
-- (855) ב: a builder report is offered as a PDF like the built-in reports, counted in max_pdf_per_month (app.pdf_take).
--
-- (1) public.custom_report_records(org, spec, filters): security INVOKER (RLS decides, exactly as custom_report_run), the
--     records the report counts, newest first by the report's date field, then by id; at most 10,000, with `more` when there
--     are more. A number view reads its current period (the one its value is). Owner (859) א: each item carries the record's
--     group keys and their names (`k1`, `l1`, `k2`, `l2`, the run's own expressions and name lookups, the names read once per
--     distinct key), so the records sheet adds the report's group fields as columns. A non-member or a business without
--     custom_reports gets {allowed: false}.
-- (2) public.custom_report_file_log(org, report, rows, format, records): 021624's custom_report_export_log body with a fifth
--     argument `p_records` (the records sheet's row count, 0..10,000; null when the file has none) and a third format, 'pdf',
--     which counts one production through app.pdf_take in the same statement as the audit entry (a refused PDF leaves no entry
--     and counts nothing: limit:max_pdf_per_month, rate:pdf, as log_export). The entry names the report (`report`, its id) and
--     `records`. A new name, not a new signature of the old one (a rename to schema app could not be re-run once a re-run of
--     021624 brought the old signature back); public.custom_report_export_log keeps its signature as a thin wrapper (records
--     null), so the live code works between the apply and the deploy.
--
-- Every statement is safe to run twice. No drops, no row removal.

create or replace function public.custom_report_records(p_org uuid, p_spec jsonb, p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql stable
security invoker
set search_path = ''
set jit = off
as $$
declare
  v jsonb;
  v_where text;
  v_g jsonb;
  v_k text[] := array['null::text', 'null::text'];
  v_l text[] := array['null::text', 'null::text'];
  v_items jsonb;
  i integer;
begin
  if p_org is null or not app.is_member(p_org) or not app.org_has_feature(p_org, 'custom_reports') then
    return jsonb_build_object('allowed', false);
  end if;
  v := app.report_builder_compile(p_org, p_spec, coalesce(p_filters, '{}'::jsonb));
  v_where := v ->> 'where';
  -- a number's value is its current period (custom_report_run's v_cur_where)
  if v ->> 'view' = 'number' then
    v_where := v_where || format(' and (%1$s >= %2$s and %1$s < %3$s)', v ->> 'date_expr',
      app.report_builder_day_bound(v ->> 'date_kind', (v ->> 'period_from')::date, v ->> 'zone'),
      app.report_builder_day_bound(v ->> 'date_kind', (v ->> 'period_to')::date + 1, v ->> 'zone'));
  end if;
  -- (859) א: each record's group keys, and their names read once per distinct key (as the run reads them after grouping)
  for i in 0 .. jsonb_array_length(v -> 'groups') - 1 loop
    v_g := v -> 'groups' -> i;
    v_k[i + 1] := v_g ->> 'expr';
    v_l[i + 1] := case when v_g ->> 'label' is not null then format(v_g ->> 'label', format('d.k%s', i + 1)) else 'null::text' end;
  end loop;
  execute format(
    'with r as (select t.id, %4$s as k1, %5$s as k2, row_number() over (order by %1$s desc nulls last, t.id) as n from %2$s where %3$s '
    || 'order by %1$s desc nulls last, t.id limit 10001), '
    || 'a as (select d.k1, %6$s as l1 from (select distinct r.k1 from r) d), '
    || 'b as (select d.k2, %7$s as l2 from (select distinct r.k2 from r) d) '
    || 'select coalesce(jsonb_agg(jsonb_build_object(''id'', r.id, ''k1'', r.k1::text, ''l1'', a.l1, ''k2'', r.k2::text, ''l2'', b.l2) order by r.n), ''[]''::jsonb) '
    || 'from r left join a on a.k1 is not distinct from r.k1 left join b on b.k2 is not distinct from r.k2',
    v ->> 'date_expr', v ->> 'from', v_where, v_k[1], v_k[2], v_l[1], v_l[2]) into v_items;
  return jsonb_build_object(
    'allowed', true,
    'object', v ->> 'object',
    'groups', (select coalesce(jsonb_agg(jsonb_build_object('key', g ->> 'key', 'kind', g ->> 'kind', 'bucket', g ->> 'bucket')), '[]'::jsonb)
                 from jsonb_array_elements(v -> 'groups') g),
    'items', case when jsonb_array_length(v_items) > 10000 then v_items - 10000 else v_items end,
    'more', jsonb_array_length(v_items) > 10000);
end;
$$;
revoke all on function public.custom_report_records(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.custom_report_records(uuid, jsonb, jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- The audit entry of a saved report's file: records and PDF
-- ----------------------------------------------------------------------------
create or replace function public.custom_report_file_log(
  p_org uuid, p_report uuid, p_rows integer, p_format text default 'csv', p_records integer default null)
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
  if p_format is null or p_format not in ('csv', 'xlsx', 'pdf') then
    raise exception 'invalid export' using errcode = '22023';
  end if;
  -- the records sheet holds at most 10,000 rows (custom_report_records); a PDF carries the summary only
  if p_records is not null and (p_records < 0 or p_records > 10000 or p_format = 'pdf') then
    raise exception 'invalid export' using errcode = '22023';
  end if;
  -- (855) ב: one production of max_pdf_per_month, in the same statement as the entry (a refusal leaves neither)
  if p_format = 'pdf' then
    perform app.pdf_take(p_org);
  end if;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'export', 'custom_reports', p_report,
          jsonb_build_object('kind', 'custom_report', 'report', p_report, 'rows', p_rows, 'format', p_format)
            || case when p_records is not null then jsonb_build_object('records', p_records) else '{}'::jsonb end);
end;
$$;
revoke all on function public.custom_report_file_log(uuid, uuid, integer, text, integer) from public, anon;
grant execute on function public.custom_report_file_log(uuid, uuid, integer, text, integer) to authenticated;

-- 021624's name, kept for the live code until the deploy: the same entry without a records count
create or replace function public.custom_report_export_log(p_org uuid, p_report uuid, p_rows integer, p_format text default 'csv')
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  perform public.custom_report_file_log(p_org, p_report, p_rows, p_format, null);
end;
$$;
revoke all on function public.custom_report_export_log(uuid, uuid, integer, text) from public, anon;
grant execute on function public.custom_report_export_log(uuid, uuid, integer, text) to authenticated;
