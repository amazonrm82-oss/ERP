-- RPT-04, RPT-05, RPT-06 (wave 4): the report builder, saved reports and dashboards.
--
-- public.custom_report_run(org, spec, filters)  ONE security INVOKER function (RPT-06: every report runs with the
--   viewer's rights, RLS decides what is counted, exactly like the built-in reports). It reads the spec against a closed
--   catalog (app.report_builder_builtin: objects, built-in fields, their kinds and SQL expressions, all fixed here) and
--   the business's ACTIVE custom fields of the allowed types, checks every operator and value, and only then builds the
--   query with format() from those fixed parts: field expressions come from the catalog, values are always quote_literal'd
--   (%L) and custom field keys are checked against ^[a-z][a-z0-9_]{0,39}$ and quoted too. No text from the caller is ever
--   pasted into the SQL. At most 200 groups (`more` says there were more). `set jit = off` (the rule for a large invoker
--   report under RLS). The hosted role's statement timeout bounds the runtime; a statement_timeout set inside a function
--   does not re-arm for the statement already running, so none is set here.
--   spec:    {object, filter?, groups?: [≤2 keys], metric: {fn: count|sum|avg|median, field?}, view, date_field?, period_days?}
--   filters: {from?, to?, team_id?, pipeline_id?}  (RPT-05's dashboard filters; team includes its sub-teams)
--   Answer:  {allowed: false} for a non-member or without the plan flag `custom_reports`; else rows of {k1, l1, k2, l2,
--            value}, total, more, metric {fn, field, money}, groups [{key, kind, date}], and for view `number` current,
--            previous and the two periods. A bad spec raises 22023 with hint report_builder:spec, an unknown field
--            report_builder:field.
--   One pass over the records: a count or a sum totals its groups before the 200 cut; an average or a median with groups
--   reads them once more. Names (statuses, people) are looked up after the cut. Tasks, meetings and the timeline are
--   "bounded" (app.report_builder_object): their read rule is costly per row, so every run reads one range of their own
--   date field (tasks created_at, meetings starts_at; an (organization_id, <date>) index each): the dashboard's dates,
--   else the report's period (default 30 days to today), cut to the object's last max_days of it (366; a number view, which
--   also reads the period before, to half of it: 183). The answer's
--   `period` says the range read and `period_cut` whether it was cut.
--   The timeline (activities) is left out for now (review H1): its read rule asks the record's own RLS per entry, and at
--   50,000 entries 30 days took 4.4 s for an 'own' member (a year 6 s for the owner), over the 4 s bound.
--   A stored custom date that is not a real day reads as empty (app.report_builder_date), never fails the report.
-- public.custom_reports  a saved spec (RPT-04). Accepted (review M1, lead's choice): a report placed on a dashboard that is
--   shared with a role is read, spec included (the admin's typed filter values too), by that role; the screens warn so. Plan flag `custom_reports`, quota `max_custom_reports` (definer trigger,
--   outsider guard first). Owners and admins of a writable business write; every member reads a report shared with their
--   role (shared_roles), or shown on a dashboard they read; owners and admins read all. The spec is checked on every write
--   (invoker trigger, the same compile as the run).
-- public.dashboards and public.dashboard_widgets (RPT-05): plan flag `dashboards` (no plan quota exists; a safety cap of
--   50 per business, hint dashboards:max), 20 widgets per dashboard (hint dashboard_widgets:max), position and width
--   (1 half, 2 full row). Same rights as the reports; a widget is read with its dashboard.
--
-- Every statement is safe to run twice. No drops, no row removal.

-- ----------------------------------------------------------------------------
-- The closed catalog of built-in fields (mirrored by src/features/report-builder/catalog.ts; test 425 compares them)
-- ----------------------------------------------------------------------------
-- kind: text | select | user | tag | number | checkbox | date (timestamptz) | day (date)
-- plain: a select whose values are codes (an enum), not ids
-- label / ord: templates with %1$s for the grouped key, read after grouping (RLS decides what a name shows)
create or replace function app.report_builder_builtin(p_object text)
returns table (key text, expr text, kind text, plain boolean, can_group boolean, can_sum boolean, money boolean, label text, ord text)
language sql immutable
set search_path = ''
as $$
  select v.key, v.expr, v.kind, v.plain, v.can_group, v.can_sum, v.money, v.label, v.ord
  from (values
    -- leads
    ('lead', 'name', 't.full_name', 'text', false, false, false, false, null, null),
    ('lead', 'company', 't.company_name', 'text', false, true, false, false, null, null),
    ('lead', 'campaign', 't.campaign', 'text', false, true, false, false, null, null),
    ('lead', 'status', 't.status_id', 'select', false, true, false, false,
      '(select x.name from public.lead_statuses x where x.id = %1$s)', '(select x.position from public.lead_statuses x where x.id = %1$s)'),
    ('lead', 'source', 't.source_id', 'select', false, true, false, false, '(select x.name from public.lead_sources x where x.id = %1$s)', null),
    ('lead', 'owner', 't.owner_id', 'user', false, true, false, false, '(select x.full_name from public.profiles x where x.id = %1$s)', null),
    ('lead', 'team', 't.team_id', 'select', false, true, false, false, '(select x.name from public.teams x where x.id = %1$s)', null),
    ('lead', 'tag', 't.tag_ids', 'tag', false, false, false, false, null, null),
    ('lead', 'score', 't.score', 'number', false, false, true, false, null, null),
    ('lead', 'budget', 't.budget_agorot', 'number', false, false, true, true, null, null),
    ('lead', 'converted', '(t.converted_at is not null)', 'checkbox', false, true, false, false, null, null),
    ('lead', 'created', 't.created_at', 'date', false, true, false, false, null, null),
    ('lead', 'last_contact', 't.last_contacted_at', 'date', false, true, false, false, null, null),
    ('lead', 'converted_at', 't.converted_at', 'date', false, true, false, false, null, null),
    -- contacts
    ('contact', 'name', 't.full_name', 'text', false, false, false, false, null, null),
    ('contact', 'job_title', 't.job_title', 'text', false, true, false, false, null, null),
    ('contact', 'city', 't.city', 'text', false, true, false, false, null, null),
    ('contact', 'type', 't.type_id', 'select', false, true, false, false,
      '(select x.name from public.record_type_options x where x.id = %1$s)', '(select x.position from public.record_type_options x where x.id = %1$s)'),
    ('contact', 'source', 't.source_id', 'select', false, true, false, false, '(select x.name from public.lead_sources x where x.id = %1$s)', null),
    ('contact', 'owner', 't.owner_id', 'user', false, true, false, false, '(select x.full_name from public.profiles x where x.id = %1$s)', null),
    ('contact', 'team', 't.team_id', 'select', false, true, false, false, '(select x.name from public.teams x where x.id = %1$s)', null),
    ('contact', 'tag', 't.tag_ids', 'tag', false, false, false, false, null, null),
    ('contact', 'created', 't.created_at', 'date', false, true, false, false, null, null),
    ('contact', 'last_contact', 't.last_contacted_at', 'date', false, true, false, false, null, null),
    -- companies
    ('company', 'name', 't.name', 'text', false, false, false, false, null, null),
    ('company', 'industry', 't.industry', 'text', false, true, false, false, null, null),
    ('company', 'city', 't.city', 'text', false, true, false, false, null, null),
    ('company', 'type', 't.type_id', 'select', false, true, false, false,
      '(select x.name from public.record_type_options x where x.id = %1$s)', '(select x.position from public.record_type_options x where x.id = %1$s)'),
    ('company', 'owner', 't.owner_id', 'user', false, true, false, false, '(select x.full_name from public.profiles x where x.id = %1$s)', null),
    ('company', 'team', 't.team_id', 'select', false, true, false, false, '(select x.name from public.teams x where x.id = %1$s)', null),
    ('company', 'tag', 't.tag_ids', 'tag', false, false, false, false, null, null),
    ('company', 'created', 't.created_at', 'date', false, true, false, false, null, null),
    -- deals
    ('deal', 'name', 't.name', 'text', false, false, false, false, null, null),
    ('deal', 'pipeline', 't.pipeline_id', 'select', false, true, false, false,
      '(select x.name from public.pipelines x where x.id = %1$s)', '(select x.position from public.pipelines x where x.id = %1$s)'),
    ('deal', 'stage', 't.stage_id', 'select', false, true, false, false,
      '(select x.name from public.stages x where x.id = %1$s)', '(select x.position from public.stages x where x.id = %1$s)'),
    ('deal', 'status', 't.status::text', 'select', true, true, false, false, null,
      '(case %1$s when ''open'' then 1 when ''won'' then 2 when ''lost'' then 3 end)'),
    ('deal', 'source', 't.source_id', 'select', false, true, false, false, '(select x.name from public.lead_sources x where x.id = %1$s)', null),
    ('deal', 'owner', 't.owner_id', 'user', false, true, false, false, '(select x.full_name from public.profiles x where x.id = %1$s)', null),
    ('deal', 'team', 't.team_id', 'select', false, true, false, false, '(select x.name from public.teams x where x.id = %1$s)', null),
    ('deal', 'tag', 't.tag_ids', 'tag', false, false, false, false, null, null),
    ('deal', 'amount', 't.amount_agorot', 'number', false, false, true, true, null, null),
    ('deal', 'probability', 't.probability', 'number', false, false, true, false, null, null),
    ('deal', 'created', 't.created_at', 'date', false, true, false, false, null, null),
    ('deal', 'expected_close', 't.expected_close_date', 'day', false, true, false, false, null, null),
    ('deal', 'closed', 't.closed_at', 'date', false, true, false, false, null, null),
    -- tasks
    ('task', 'title', 't.title', 'text', false, false, false, false, null, null),
    ('task', 'status', 't.status::text', 'select', true, true, false, false, null,
      '(case %1$s when ''open'' then 1 when ''done'' then 2 when ''cancelled'' then 3 end)'),
    ('task', 'task_type', 't.task_type', 'select', true, true, false, false, null, null),
    ('task', 'owner', 't.owner_id', 'user', false, true, false, false, '(select x.full_name from public.profiles x where x.id = %1$s)', null),
    ('task', 'team', 't.team_id', 'select', false, true, false, false, '(select x.name from public.teams x where x.id = %1$s)', null),
    ('task', 'created', 't.created_at', 'date', false, true, false, false, null, null),
    ('task', 'due', 't.due_at', 'date', false, true, false, false, null, null),
    ('task', 'completed', 't.completed_at', 'date', false, true, false, false, null, null),
    -- meetings (blocked time is never counted)
    ('meeting', 'title', 't.title', 'text', false, false, false, false, null, null),
    ('meeting', 'status', 't.status', 'select', true, true, false, false, null,
      '(case %1$s when ''planned'' then 1 when ''held'' then 2 when ''no_show'' then 3 when ''cancelled'' then 4 end)'),
    ('meeting', 'owner', 't.owner_id', 'user', false, true, false, false, '(select x.full_name from public.profiles x where x.id = %1$s)', null),
    ('meeting', 'meeting_type', 't.meeting_type_id', 'select', false, true, false, false,
      '(select x.name from public.meeting_types x where x.id = %1$s)', '(select x.position from public.meeting_types x where x.id = %1$s)'),
    ('meeting', 'starts', 't.starts_at', 'date', false, true, false, false, null, null),
    ('meeting', 'created', 't.created_at', 'date', false, true, false, false, null, null)
  ) as v(obj, key, expr, kind, plain, can_group, can_sum, money, label, ord)
  where v.obj = p_object
$$;
revoke all on function app.report_builder_builtin(text) from public, anon;
grant execute on function app.report_builder_builtin(text) to authenticated;

-- The table, the default date field and the base condition of each object. `max_days` (null = none): the object's rows
-- are judged by a per-row read rule that is costly at size (tasks, meetings, the timeline), so every run of it reads one
-- date range of its date field (date_key only, through an (organization_id, <date>) index): the dashboard's dates, else
-- the report's own period (period_days, default 30, ending today), cut to its last max_days.
create or replace function app.report_builder_object(p_object text)
returns table (table_name text, base text, date_key text, has_team boolean, has_custom boolean, max_days integer)
language sql immutable
set search_path = ''
as $$
  select v.table_name, v.base, v.date_key, v.has_team, v.has_custom, v.max_days
  from (values
    ('lead', 'leads', 't.deleted_at is null', 'created', true, true, null::integer),
    ('contact', 'contacts', 't.deleted_at is null', 'created', true, true, null::integer),
    ('company', 'companies', 't.deleted_at is null', 'created', true, true, null::integer),
    ('deal', 'deals', 't.deleted_at is null', 'created', true, true, null::integer),
    ('task', 'tasks', 't.deleted_at is null', 'created', true, false, 366),
    ('meeting', 'meetings', 'not t.is_block', 'starts', false, false, 366)
  ) as v(obj, table_name, base, date_key, has_team, has_custom, max_days)
  where v.obj = p_object
$$;

revoke all on function app.report_builder_object(text) from public, anon;
grant execute on function app.report_builder_object(text) to authenticated;

-- the index the tasks' date range reads (meetings_org_start_idx exists)
create index if not exists tasks_org_created_idx on public.tasks (organization_id, created_at);

-- One field (built-in, or `cf:<key>` an active custom field of an allowed type), or null when unknown. Invoker: the
-- business's field definitions are read under the caller's RLS.
create or replace function app.report_builder_field(p_org uuid, p_object text, p_key text)
returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_row record;
  v_key text;
  v_type text;
  v_ref text;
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
  select f.field_type into v_type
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
  end if;
  return null;
end;
$$;
revoke all on function app.report_builder_field(uuid, text, text) from public, anon;
grant execute on function app.report_builder_field(uuid, text, text) to authenticated;

create or replace function app.report_builder_bad(p_what text) returns void
language plpgsql immutable
set search_path = ''
as $$
begin
  -- p_what is one of this file's fixed words (never the caller's text); it travels in the detail only
  raise exception 'report builder: the spec is not valid' using errcode = '22023', hint = 'report_builder:spec', detail = p_what;
end;
$$;
revoke all on function app.report_builder_bad(text) from public, anon;
grant execute on function app.report_builder_bad(text) to authenticated;

-- A plain date 'YYYY-MM-DD' (a real day), else null.
create or replace function app.report_builder_date(p_text text) returns date
language plpgsql immutable
set search_path = ''
as $$
begin
  -- the shape, a real day (pg_input_is_valid, no exception block) and never year 0
  if p_text is null or p_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or left(p_text, 4) = '0000'
     or not pg_input_is_valid(p_text, 'date') then
    return null;
  end if;
  return p_text::date;
end;
$$;
revoke all on function app.report_builder_date(text) from public, anon;
grant execute on function app.report_builder_date(text) to authenticated;

-- The SQL of one day bound for a date field: the start of that day in the business zone (date) or the day itself (day).
create or replace function app.report_builder_day_bound(p_kind text, p_day date, p_zone text) returns text
language sql immutable
set search_path = ''
as $$
  select case when p_kind = 'day' then format('%L::date', p_day)
              else format('(%L::date::timestamp at time zone %L)', p_day, p_zone) end
$$;
revoke all on function app.report_builder_day_bound(text, date, text) from public, anon;
grant execute on function app.report_builder_day_bound(text, date, text) to authenticated;

-- One filter condition (the LST-05 tree's leaf) as SQL, from the field's fixed expression and quoted values only.
create or replace function app.report_builder_condition(p_org uuid, p_object text, p_cond jsonb, p_zone text, p_today date)
returns text
language plpgsql stable
set search_path = ''
as $$
declare
  v_field jsonb;
  v_expr text;
  v_kind text;
  v_op text := p_cond ->> 'op';
  v_value text := p_cond ->> 'value';
  v_num numeric;
  v_days integer;
  v_day date;
  v_from date;
begin
  if jsonb_typeof(p_cond) <> 'object' then
    perform app.report_builder_bad('condition');
  end if;
  v_field := app.report_builder_field(p_org, p_object, p_cond ->> 'field');
  if v_field is null then
    raise exception 'report builder: unknown field' using errcode = '22023', hint = 'report_builder:field';
  end if;
  v_expr := v_field ->> 'expr';
  v_kind := v_field ->> 'kind';
  if v_value is not null and char_length(v_value) > 200 then
    perform app.report_builder_bad('value');
  end if;

  if v_op in ('empty', 'not_empty') and v_kind <> 'checkbox' then
    if v_kind = 'tag' then
      return format('(coalesce(cardinality(%s), 0) %s 0)', v_expr, case when v_op = 'empty' then '=' else '>' end);
    elsif v_kind = 'text' then
      return format('(coalesce(%s, '''') %s '''')', v_expr, case when v_op = 'empty' then '=' else '<>' end);
    end if;
    return format('(%s is %s null)', v_expr, case when v_op = 'empty' then '' else 'not' end);
  end if;

  if v_kind = 'text' then
    if v_value is null or btrim(v_value) = '' then
      perform app.report_builder_bad('value');
    end if;
    if v_op = 'contains' then
      return format('(strpos(lower(coalesce(%s, '''')), lower(%L)) > 0)', v_expr, btrim(v_value));
    elsif v_op = 'not_contains' then
      return format('(strpos(lower(coalesce(%s, '''')), lower(%L)) = 0)', v_expr, btrim(v_value));
    elsif v_op = 'equals' then
      return format('(lower(btrim(coalesce(%s, ''''))) = lower(%L))', v_expr, btrim(v_value));
    end if;
  elsif v_kind in ('select', 'user') then
    if v_op in ('is', 'is_not') then
      if v_kind = 'user' and v_value = 'me' then
        v_value := auth.uid()::text;
      elsif not coalesce((v_field ->> 'plain')::boolean, false)
            and (v_value is null or v_value !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
        perform app.report_builder_bad('value');
      elsif v_value is null or v_value = '' then
        perform app.report_builder_bad('value');
      end if;
      return format('(%s::text %s %L)', v_expr, case when v_op = 'is' then '=' else 'is distinct from' end, v_value);
    end if;
  elsif v_kind = 'tag' then
    if v_op in ('has', 'has_not') then
      if v_value is null or v_value !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        perform app.report_builder_bad('value');
      end if;
      return format('(%s(%L::uuid = any(coalesce(%s, ''{}''::uuid[]))))', case when v_op = 'has' then '' else 'not ' end, v_value, v_expr);
    end if;
  elsif v_kind = 'number' then
    if v_op in ('equals', 'gt', 'lt') then
      if v_value is null or v_value !~ '^-?[0-9]{1,13}(\.[0-9]{1,4})?$' then
        perform app.report_builder_bad('value');
      end if;
      -- a money field is typed in shekels and stored in agorot
      v_num := v_value::numeric * case when (v_field ->> 'money')::boolean then 100 else 1 end;
      return format('(%s %s %L::numeric)', v_expr, case v_op when 'equals' then '=' when 'gt' then '>' else '<' end, v_num);
    end if;
  elsif v_kind = 'checkbox' then
    if v_op = 'is_true' then
      return format('(coalesce(%s, false))', v_expr);
    elsif v_op = 'is_false' then
      return format('(not coalesce(%s, false))', v_expr);
    end if;
  elsif v_kind in ('date', 'day') then
    if v_op in ('on_or_after', 'before') then
      v_day := app.report_builder_date(v_value);
      if v_day is null then
        perform app.report_builder_bad('value');
      end if;
      return format('(%s %s %s)', v_expr, case when v_op = 'before' then '<' else '>=' end, app.report_builder_day_bound(v_kind, v_day, p_zone));
    elsif v_op in ('last_days', 'older_than_days') then
      if v_value is null or v_value !~ '^[0-9]{1,4}$' or v_value::integer not between 1 and 3660 then
        perform app.report_builder_bad('value');
      end if;
      v_days := v_value::integer;
      if v_op = 'last_days' then
        return format('(%s >= %s)', v_expr, app.report_builder_day_bound(v_kind, p_today - v_days + 1, p_zone));
      end if;
      return format('(%s < %s)', v_expr, app.report_builder_day_bound(v_kind, p_today - v_days, p_zone));
    elsif v_op in ('this_week', 'this_month') then
      -- the week starts on Sunday (Israel)
      v_from := case when v_op = 'this_week' then p_today - extract(dow from p_today)::integer else date_trunc('month', p_today)::date end;
      return format('(%s >= %s and %s < %s)', v_expr, app.report_builder_day_bound(v_kind, v_from, p_zone),
        v_expr, app.report_builder_day_bound(v_kind, p_today + 1, p_zone));
    end if;
  end if;
  perform app.report_builder_bad('operator');
  return null;
end;
$$;
revoke all on function app.report_builder_condition(uuid, text, jsonb, text, date) from public, anon;
grant execute on function app.report_builder_condition(uuid, text, jsonb, text, date) to authenticated;

-- A group key: a field that can be grouped, or a date field by `:day`, `:week` (from Sunday) or `:month`.
create or replace function app.report_builder_group(p_org uuid, p_object text, p_key text, p_zone text)
returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_base text;
  v_bucket text;
  v_field jsonb;
  v_day text;
begin
  if p_key is null or char_length(p_key) > 60 then
    perform app.report_builder_bad('group');
  end if;
  if p_key ~ ':(day|week|month)$' then
    v_bucket := substring(p_key from ':(day|week|month)$');
    v_base := left(p_key, char_length(p_key) - char_length(v_bucket) - 1);
  else
    v_base := p_key;
  end if;
  v_field := app.report_builder_field(p_org, p_object, v_base);
  if v_field is null then
    raise exception 'report builder: unknown field' using errcode = '22023', hint = 'report_builder:field';
  end if;
  if v_field ->> 'kind' in ('date', 'day') then
    if v_bucket is null then
      perform app.report_builder_bad('date group needs a bucket');
    end if;
    v_day := case when v_field ->> 'kind' = 'day' then format('(%s)', v_field ->> 'expr')
                  else format('((%s) at time zone %L)::date', v_field ->> 'expr', p_zone) end;
    return jsonb_build_object('key', p_key, 'kind', 'date', 'bucket', v_bucket,
      'expr', case v_bucket when 'day' then v_day
                            when 'week' then format('(%1$s - extract(dow from %1$s)::integer)', v_day)
                            else format('(date_trunc(''month'', %s)::date)', v_day) end);
  end if;
  if v_bucket is not null or not (v_field ->> 'can_group')::boolean then
    perform app.report_builder_bad('field cannot be grouped');
  end if;
  return jsonb_build_object('key', p_key, 'kind', v_field ->> 'kind', 'plain', v_field -> 'plain', 'expr', v_field ->> 'expr',
    'label', v_field -> 'label', 'ord', v_field -> 'ord');
end;
$$;
revoke all on function app.report_builder_group(uuid, text, text, text) from public, anon;
grant execute on function app.report_builder_group(uuid, text, text, text) to authenticated;

-- The whole spec, checked and compiled into fixed SQL parts. Raises 22023 on anything outside the closed lists.
create or replace function app.report_builder_compile(p_org uuid, p_spec jsonb, p_filters jsonb)
returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_object text;
  v_obj record;
  v_zone text;
  v_today date;
  v_where text[];
  v_tree jsonb;
  v_group jsonb;
  v_parts text[];
  v_cond jsonb;
  v_groups jsonb := '[]'::jsonb;
  v_g jsonb;
  v_metric jsonb;
  v_fn text;
  v_mfield jsonb;
  v_msql text;
  v_view text;
  v_date jsonb;
  v_from date;
  v_to date;
  v_period integer;
  v_cut boolean := false;
  v_max integer;
  v_team text;
  v_pipeline text;
  v_count integer := 0;
  v_key text;
begin
  if jsonb_typeof(p_spec) is distinct from 'object' or octet_length(p_spec::text) > 8000 then
    perform app.report_builder_bad('spec');
  end if;
  if p_filters is not null and jsonb_typeof(p_filters) <> 'object' then
    perform app.report_builder_bad('filters');
  end if;
  v_object := p_spec ->> 'object';
  select o.* into v_obj from app.report_builder_object(v_object) o;
  if not found then
    perform app.report_builder_bad('object');
  end if;
  select coalesce(o.timezone, 'Asia/Jerusalem') into v_zone from public.organizations o where o.id = p_org;
  v_zone := coalesce(v_zone, 'Asia/Jerusalem');
  v_today := (now() at time zone v_zone)::date;
  v_where := array[format('t.organization_id = %L::uuid', p_org), v_obj.base];

  -- filter: the LST-05 tree {match, groups: [{match, conditions: [...]}]} (5 groups of 10 at most, as the lists)
  v_tree := p_spec -> 'filter';
  if v_tree is not null and jsonb_typeof(v_tree) <> 'null' then
    if jsonb_typeof(v_tree) <> 'object' or coalesce(v_tree ->> 'match', '') not in ('all', 'any') or jsonb_typeof(v_tree -> 'groups') is distinct from 'array'
       or jsonb_array_length(v_tree -> 'groups') not between 1 and 5 then
      perform app.report_builder_bad('filter');
    end if;
    v_parts := array[]::text[];
    for v_group in select value from jsonb_array_elements(v_tree -> 'groups') loop
      if jsonb_typeof(v_group) <> 'object' or coalesce(v_group ->> 'match', '') not in ('all', 'any') or jsonb_typeof(v_group -> 'conditions') is distinct from 'array'
         or jsonb_array_length(v_group -> 'conditions') not between 1 and 10 then
        perform app.report_builder_bad('filter group');
      end if;
      v_parts := v_parts || ('(' || (
        select string_agg(app.report_builder_condition(p_org, v_object, c.value, v_zone, v_today),
                          case when v_group ->> 'match' = 'all' then ' and ' else ' or ' end)
          from jsonb_array_elements(v_group -> 'conditions') c) || ')');
    end loop;
    v_where := v_where || ('(' || array_to_string(v_parts, case when v_tree ->> 'match' = 'all' then ' and ' else ' or ' end) || ')');
  end if;

  -- view
  v_view := coalesce(p_spec ->> 'view', 'table');
  if v_view not in ('table', 'bars', 'line', 'funnel', 'number') then
    perform app.report_builder_bad('view');
  end if;

  -- groups: none, one or two
  if p_spec ? 'groups' and jsonb_typeof(p_spec -> 'groups') <> 'null' then
    if jsonb_typeof(p_spec -> 'groups') <> 'array' or jsonb_array_length(p_spec -> 'groups') > 2 then
      perform app.report_builder_bad('groups');
    end if;
    for v_g in select value from jsonb_array_elements(p_spec -> 'groups') loop
      if jsonb_typeof(v_g) <> 'string' then
        perform app.report_builder_bad('group');
      end if;
      v_groups := v_groups || jsonb_build_array(app.report_builder_group(p_org, v_object, v_g #>> '{}', v_zone));
    end loop;
    if jsonb_array_length(v_groups) = 2 and v_groups -> 0 ->> 'key' = v_groups -> 1 ->> 'key' then
      perform app.report_builder_bad('the same group twice');
    end if;
  end if;
  v_count := jsonb_array_length(v_groups);
  if v_view = 'number' and v_count > 0 then
    perform app.report_builder_bad('a number has no groups');
  elsif v_view in ('bars', 'line', 'funnel') and v_count = 0 then
    perform app.report_builder_bad('a chart needs a group');
  elsif v_view = 'line' and (v_count <> 1 or v_groups -> 0 ->> 'kind' <> 'date') then
    -- one line only: a second series could be told apart by colour alone (DSN-13)
    perform app.report_builder_bad('a line goes by one date group');
  elsif v_view = 'funnel' and (v_count <> 1 or v_groups -> 0 ->> 'kind' = 'date') then
    perform app.report_builder_bad('a funnel has one group of steps');
  end if;

  -- metric
  v_metric := coalesce(p_spec -> 'metric', '{"fn": "count"}'::jsonb);
  if jsonb_typeof(v_metric) <> 'object' then
    perform app.report_builder_bad('metric');
  end if;
  v_fn := v_metric ->> 'fn';
  if v_fn = 'count' then
    v_msql := 'count(*)::numeric';
  elsif v_fn in ('sum', 'avg', 'median') then
    v_mfield := app.report_builder_field(p_org, v_object, v_metric ->> 'field');
    if v_mfield is null then
      raise exception 'report builder: unknown field' using errcode = '22023', hint = 'report_builder:field';
    end if;
    if not (v_mfield ->> 'can_sum')::boolean then
      perform app.report_builder_bad('metric field');
    end if;
    v_msql := case v_fn when 'sum' then format('coalesce(sum(%s), 0)::numeric', v_mfield ->> 'expr')
                        when 'avg' then format('round(avg(%s)::numeric, 2)', v_mfield ->> 'expr')
                        else format('round((percentile_cont(0.5) within group (order by %s))::numeric, 2)', v_mfield ->> 'expr') end;
  else
    perform app.report_builder_bad('metric');
  end if;

  -- the date field: the dashboard's range and the number's periods
  v_date := app.report_builder_field(p_org, v_object, coalesce(p_spec ->> 'date_field', v_obj.date_key));
  if v_date is null or v_date ->> 'kind' not in ('date', 'day') then
    perform app.report_builder_bad('date field');
  end if;
  if p_spec ? 'period_days' and jsonb_typeof(p_spec -> 'period_days') <> 'null' then
    if jsonb_typeof(p_spec -> 'period_days') <> 'number' or (p_spec ->> 'period_days') !~ '^[0-9]{1,3}$'
       or (p_spec ->> 'period_days')::integer not between 1 and 366 then
      perform app.report_builder_bad('period');
    end if;
  end if;
  v_period := coalesce((p_spec ->> 'period_days')::integer, 30);

  v_from := app.report_builder_date(p_filters ->> 'from');
  v_to := app.report_builder_date(p_filters ->> 'to');
  if (p_filters ->> 'from' is not null and v_from is null) or (p_filters ->> 'to' is not null and v_to is null)
     or (v_from is null) <> (v_to is null) or v_to < v_from or v_to - v_from > 3660 then
    perform app.report_builder_bad('date range');
  end if;
  -- a bounded object reads one range of its own indexed date field, cut to its last max_days (H1 of the review)
  if v_obj.max_days is not null and v_date ->> 'key' <> v_obj.date_key then
    perform app.report_builder_bad('this object reads its own date field');
  end if;
  if v_from is null and (v_obj.max_days is not null or v_view = 'number') then
    v_to := v_today;
    v_from := v_today - v_period + 1;
  end if;
  -- a number reads its period and the one before it, so on a bounded object each is cut to half the days (delta review)
  v_max := v_obj.max_days;
  if v_view = 'number' then
    v_max := v_max / 2;
  end if;
  if v_max is not null and v_to - v_from + 1 > v_max then
    v_from := v_to - v_max + 1;
    v_cut := true;
  end if;
  if v_from is not null and v_view <> 'number' then
    v_where := v_where || format('(%1$s >= %2$s and %1$s < %3$s)', v_date ->> 'expr',
      app.report_builder_day_bound(v_date ->> 'kind', v_from, v_zone), app.report_builder_day_bound(v_date ->> 'kind', v_to + 1, v_zone));
  end if;

  -- team (with its sub-teams) and pipeline: only where the object has them; the answer says whether they applied
  v_team := p_filters ->> 'team_id';
  if v_team is not null then
    if v_team !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      perform app.report_builder_bad('team');
    end if;
    if v_obj.has_team then
      v_where := v_where || format(
        '(t.team_id in (with recursive d(id) as (select %1$L::uuid union select x.id from public.teams x join d on x.parent_team_id = d.id '
        || 'where x.organization_id = %2$L::uuid) select d.id from d))', v_team, p_org);
    end if;
  end if;
  v_pipeline := p_filters ->> 'pipeline_id';
  if v_pipeline is not null then
    if v_pipeline !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      perform app.report_builder_bad('pipeline');
    end if;
    if v_object = 'deal' then
      v_where := v_where || format('(t.pipeline_id = %L::uuid)', v_pipeline);
    end if;
  end if;

  return jsonb_build_object(
    'object', v_object,
    'from', format('public.%I t', v_obj.table_name),
    'where', array_to_string(v_where, ' and '),
    'groups', v_groups,
    'metric', v_msql,
    'metric_info', jsonb_build_object('fn', v_fn, 'field', v_metric ->> 'field', 'money', coalesce((v_mfield ->> 'money')::boolean, false)),
    'view', v_view,
    'date_expr', v_date ->> 'expr',
    'date_kind', v_date ->> 'kind',
    'zone', v_zone,
    'period_from', v_from,
    'period_to', v_to,
    'team_applied', v_team is not null and v_obj.has_team,
    'pipeline_applied', v_pipeline is not null and v_object = 'deal',
    'bounded', v_obj.max_days is not null,
    'period_cut', v_cut);
end;
$$;
revoke all on function app.report_builder_compile(uuid, jsonb, jsonb) from public, anon;
grant execute on function app.report_builder_compile(uuid, jsonb, jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- The run (RPT-04 / RPT-06): security invoker, RLS decides
-- ----------------------------------------------------------------------------
create or replace function public.custom_report_run(p_org uuid, p_spec jsonb, p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql stable
security invoker
set search_path = ''
set jit = off
as $$
declare
  v jsonb;
  v_g jsonb;
  v_k text[] := array['null::text', 'null::text'];
  v_l text[] := array['null::text', 'null::text'];
  v_o text[] := array[]::text[];
  v_sql text;
  v_rows jsonb;
  v_total numeric;
  v_current numeric;
  v_previous numeric;
  v_len integer;
  v_cur_where text;
  v_prev_where text;
  i integer;
begin
  if p_org is null or not app.is_member(p_org) or not app.org_has_feature(p_org, 'custom_reports') then
    return jsonb_build_object('allowed', false);
  end if;
  v := app.report_builder_compile(p_org, p_spec, coalesce(p_filters, '{}'::jsonb));

  if v ->> 'view' = 'number' then
    v_len := (v ->> 'period_to')::date - (v ->> 'period_from')::date + 1;
    v_cur_where := format('(%1$s >= %2$s and %1$s < %3$s)', v ->> 'date_expr',
      app.report_builder_day_bound(v ->> 'date_kind', (v ->> 'period_from')::date, v ->> 'zone'),
      app.report_builder_day_bound(v ->> 'date_kind', (v ->> 'period_to')::date + 1, v ->> 'zone'));
    v_prev_where := format('(%1$s >= %2$s and %1$s < %3$s)', v ->> 'date_expr',
      app.report_builder_day_bound(v ->> 'date_kind', (v ->> 'period_from')::date - v_len, v ->> 'zone'),
      app.report_builder_day_bound(v ->> 'date_kind', (v ->> 'period_from')::date, v ->> 'zone'));
    execute format('select %s from %s where %s and %s', v ->> 'metric', v ->> 'from', v ->> 'where', v_cur_where) into v_current;
    execute format('select %s from %s where %s and %s', v ->> 'metric', v ->> 'from', v ->> 'where', v_prev_where) into v_previous;
    return jsonb_build_object(
      'allowed', true,
      'view', 'number',
      'metric', v -> 'metric_info',
      'current', v_current,
      'previous', v_previous,
      'period', jsonb_build_object('from', v ->> 'period_from', 'to', v ->> 'period_to'),
      'previous_period', jsonb_build_object('from', ((v ->> 'period_from')::date - v_len)::text, 'to', ((v ->> 'period_from')::date - 1)::text),
      'period_cut', v -> 'period_cut',
      'team_applied', v -> 'team_applied',
      'pipeline_applied', v -> 'pipeline_applied');
  end if;

  for i in 0 .. jsonb_array_length(v -> 'groups') - 1 loop
    v_g := v -> 'groups' -> i;
    v_k[i + 1] := v_g ->> 'expr';
    -- names are read after the 201 cut (L2 of the review): at most 201 lookups per group
    v_l[i + 1] := case when v_g ->> 'label' is not null then format(v_g ->> 'label', format('r.k%s', i + 1)) else 'null::text' end;
  end loop;
  -- order: by date, else the list's own order (stages, statuses), else the biggest first
  if jsonb_array_length(v -> 'groups') > 0 then
    v_g := v -> 'groups' -> 0;
    if v_g ->> 'kind' = 'date' then
      v_o := array['g.k1 asc nulls last'];
    elsif v_g ->> 'ord' is not null then
      v_o := array[format(v_g ->> 'ord', 'g.k1') || ' asc nulls last', 'g.k1::text'];
    else
      v_o := array['g.value desc nulls last', 'g.k1::text'];
    end if;
    if jsonb_array_length(v -> 'groups') = 2 then
      v_g := v -> 'groups' -> 1;
      if v_g ->> 'kind' = 'date' then
        v_o := v_o || 'g.k2 asc nulls last'::text;
      elsif v_g ->> 'ord' is not null then
        v_o := v_o || (format(v_g ->> 'ord', 'g.k2') || ' asc nulls last') || 'g.k2::text'::text;
      else
        v_o := v_o || 'g.value desc nulls last'::text || 'g.k2::text'::text;
      end if;
    end if;
  else
    v_o := array['g.value desc'];
  end if;

  -- one pass over the records (H1 of the review): a count or a sum totals its groups' values before the cut; an average or
  -- a median has no such total, so it is read again only when there are groups
  v_sql := format(
    'select coalesce(jsonb_agg(jsonb_build_object(''k1'', r.k1::text, ''l1'', %1$s, ''k2'', r.k2::text, ''l2'', %2$s, ''value'', r.value) order by r.n), ''[]''::jsonb), '
    || 'max(r.total) '
    || 'from (select g.k1, g.k2, g.value, row_number() over (order by %3$s) as n, sum(g.value) over () as total '
    || 'from (select %4$s as k1, %5$s as k2, %6$s as value from %7$s where %8$s group by 1, 2) g) r where r.n <= 201',
    v_l[1], v_l[2], array_to_string(v_o, ', '), v_k[1], v_k[2], v ->> 'metric', v ->> 'from', v ->> 'where');
  execute v_sql into v_rows, v_total;
  if v -> 'metric_info' ->> 'fn' in ('count', 'sum') then
    v_total := coalesce(v_total, 0);
  elsif jsonb_array_length(v -> 'groups') = 0 then
    v_total := (v_rows -> 0 ->> 'value')::numeric;
  else
    execute format('select %s from %s where %s', v ->> 'metric', v ->> 'from', v ->> 'where') into v_total;
  end if;

  return jsonb_build_object(
    'allowed', true,
    'view', v ->> 'view',
    'metric', v -> 'metric_info',
    'groups', (select coalesce(jsonb_agg(jsonb_build_object('key', g ->> 'key', 'kind', g ->> 'kind', 'bucket', g ->> 'bucket')), '[]'::jsonb)
                 from jsonb_array_elements(v -> 'groups') g),
    'rows', case when jsonb_array_length(v_rows) > 200 then v_rows - 200 else v_rows end,
    'more', jsonb_array_length(v_rows) > 200,
    'total', v_total,
    -- a bounded object always reads one range: the screen says which
    'period', case when (v ->> 'bounded')::boolean then jsonb_build_object('from', v ->> 'period_from', 'to', v ->> 'period_to') end,
    'period_cut', v -> 'period_cut',
    'team_applied', v -> 'team_applied',
    'pipeline_applied', v -> 'pipeline_applied');
end;
$$;
revoke all on function public.custom_report_run(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.custom_report_run(uuid, jsonb, jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- Saved reports and dashboards
-- ----------------------------------------------------------------------------
create table if not exists public.custom_reports (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  name             text not null check (char_length(btrim(name)) between 1 and 80),
  spec             jsonb not null check (jsonb_typeof(spec) = 'object' and octet_length(spec::text) <= 8000),
  -- the roles besides owners and admins who read it
  shared_roles     text[] not null default '{}'::text[]
                   check (shared_roles <@ array['manager', 'member', 'viewer']::text[]),
  created_by       uuid default auth.uid() references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index if not exists custom_reports_name_key on public.custom_reports (organization_id, lower(btrim(name)));

create table if not exists public.dashboards (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  name             text not null check (char_length(btrim(name)) between 1 and 80),
  shared_roles     text[] not null default '{}'::text[]
                   check (shared_roles <@ array['manager', 'member', 'viewer']::text[]),
  created_by       uuid default auth.uid() references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index if not exists dashboards_name_key on public.dashboards (organization_id, lower(btrim(name)));

create table if not exists public.dashboard_widgets (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  dashboard_id     uuid not null,
  report_id        uuid not null,
  position         integer not null default 0 check (position between 0 and 1000),
  width            smallint not null default 1 check (width in (1, 2)),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint dashboard_widgets_dashboard_fk foreign key (organization_id, dashboard_id)
    references public.dashboards (organization_id, id) on delete cascade,
  constraint dashboard_widgets_report_fk foreign key (organization_id, report_id)
    references public.custom_reports (organization_id, id) on delete cascade
);
create index if not exists dashboard_widgets_dashboard_idx on public.dashboard_widgets (organization_id, dashboard_id, position);
create index if not exists dashboard_widgets_report_idx on public.dashboard_widgets (organization_id, report_id);

alter table public.custom_reports enable row level security;
alter table public.dashboards enable row level security;
alter table public.dashboard_widgets enable row level security;

revoke all on public.custom_reports from anon, authenticated;
grant select, delete on public.custom_reports to authenticated;
grant insert (organization_id, name, spec, shared_roles) on public.custom_reports to authenticated;
grant update (name, spec, shared_roles) on public.custom_reports to authenticated;

revoke all on public.dashboards from anon, authenticated;
grant select, delete on public.dashboards to authenticated;
grant insert (organization_id, name, shared_roles) on public.dashboards to authenticated;
grant update (name, shared_roles) on public.dashboards to authenticated;

revoke all on public.dashboard_widgets from anon, authenticated;
grant select, delete on public.dashboard_widgets to authenticated;
grant insert (organization_id, dashboard_id, report_id, position, width) on public.dashboard_widgets to authenticated;
grant update (position, width) on public.dashboard_widgets to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_reports' and policyname = 'custom_reports_select') then
    create policy custom_reports_select on public.custom_reports for select to authenticated
      using (app.is_member(organization_id)
             and (app.is_admin(organization_id)
                  or app.role_in(organization_id)::text = any (shared_roles)
                  -- a report on a dashboard the person reads (dashboard_widgets_select decides)
                  or exists (select 1 from public.dashboard_widgets w
                              where w.organization_id = custom_reports.organization_id and w.report_id = custom_reports.id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_reports' and policyname = 'custom_reports_insert') then
    create policy custom_reports_insert on public.custom_reports for insert to authenticated
      -- the plan flag and the allowance: trigger custom_reports_quota (every writer)
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_reports' and policyname = 'custom_reports_update') then
    create policy custom_reports_update on public.custom_reports for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_reports' and policyname = 'custom_reports_delete') then
    create policy custom_reports_delete on public.custom_reports for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'dashboards' and policyname = 'dashboards_select') then
    create policy dashboards_select on public.dashboards for select to authenticated
      using (app.is_member(organization_id)
             and (app.is_admin(organization_id) or app.role_in(organization_id)::text = any (shared_roles)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'dashboards' and policyname = 'dashboards_insert') then
    create policy dashboards_insert on public.dashboards for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'dashboards' and policyname = 'dashboards_update') then
    create policy dashboards_update on public.dashboards for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'dashboards' and policyname = 'dashboards_delete') then
    create policy dashboards_delete on public.dashboards for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'dashboard_widgets' and policyname = 'dashboard_widgets_select') then
    create policy dashboard_widgets_select on public.dashboard_widgets for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.dashboards d
                          where d.organization_id = dashboard_widgets.organization_id and d.id = dashboard_widgets.dashboard_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'dashboard_widgets' and policyname = 'dashboard_widgets_insert') then
    create policy dashboard_widgets_insert on public.dashboard_widgets for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'dashboard_widgets' and policyname = 'dashboard_widgets_update') then
    create policy dashboard_widgets_update on public.dashboard_widgets for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'dashboard_widgets' and policyname = 'dashboard_widgets_delete') then
    create policy dashboard_widgets_delete on public.dashboard_widgets for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Plan flags, allowances, caps and the spec check
-- ----------------------------------------------------------------------------
create or replace function app.custom_reports_quota() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_limit numeric;
begin
  -- outsider guard: a person who may not write reports is refused by RLS (42501) right after this trigger;
  -- answering here would tell them the business's plan state
  if auth.uid() is not null and not (app.is_admin(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;
  if not app.org_has_feature(new.organization_id, 'custom_reports') then
    raise exception 'custom reports are not in this plan' using errcode = 'P0001', hint = 'feature:custom_reports';
  end if;
  v_limit := app.org_limit(new.organization_id, 'max_custom_reports');
  if v_limit is null then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('custom_reports:' || new.organization_id::text, 0));
  if (select count(*) from public.custom_reports r where r.organization_id = new.organization_id) + 1 > v_limit then
    raise exception 'plan limit reached (max_custom_reports = %)', v_limit using errcode = 'P0001', hint = 'limit:max_custom_reports';
  end if;
  return new;
end;
$$;
revoke all on function app.custom_reports_quota() from public, anon, authenticated;

-- The spec of a person's write is checked by the run's own compile (invoker: the custom fields under the person's RLS).
create or replace function app.custom_reports_spec_check() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' and (app.is_admin(new.organization_id) and app.org_writable(new.organization_id))
     and (tg_op = 'INSERT' or new.spec is distinct from old.spec) then
    perform app.report_builder_compile(new.organization_id, new.spec, '{}'::jsonb);
  end if;
  return new;
end;
$$;
revoke all on function app.custom_reports_spec_check() from public, anon;
grant execute on function app.custom_reports_spec_check() to authenticated;

create or replace function app.dashboards_quota() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not (app.is_admin(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;
  if not app.org_has_feature(new.organization_id, 'dashboards') then
    raise exception 'dashboards are not in this plan' using errcode = 'P0001', hint = 'feature:dashboards';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('dashboards:' || new.organization_id::text, 0));
  if (select count(*) from public.dashboards d where d.organization_id = new.organization_id) >= 50 then
    raise exception 'at most 50 dashboards' using errcode = 'P0001', hint = 'dashboards:max';
  end if;
  return new;
end;
$$;
revoke all on function app.dashboards_quota() from public, anon, authenticated;

create or replace function app.dashboard_widgets_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not (app.is_admin(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;
  if not app.org_has_feature(new.organization_id, 'dashboards') then
    raise exception 'dashboards are not in this plan' using errcode = 'P0001', hint = 'feature:dashboards';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('dashboard_widgets:' || new.dashboard_id::text, 0));
  if (select count(*) from public.dashboard_widgets w
       where w.organization_id = new.organization_id and w.dashboard_id = new.dashboard_id) >= 20 then
    raise exception 'at most 20 widgets on a dashboard' using errcode = 'P0001', hint = 'dashboard_widgets:max';
  end if;
  return new;
end;
$$;
revoke all on function app.dashboard_widgets_check() from public, anon, authenticated;

create or replace trigger custom_reports_quota before insert on public.custom_reports
  for each row execute function app.custom_reports_quota();
create or replace trigger custom_reports_spec_check before insert or update on public.custom_reports
  for each row execute function app.custom_reports_spec_check();
create or replace trigger custom_reports_touch before insert or update on public.custom_reports
  for each row execute function app.touch_row();
create or replace trigger custom_reports_audit after insert or update or delete on public.custom_reports
  for each row execute function app.audit_row();

create or replace trigger dashboards_quota before insert on public.dashboards
  for each row execute function app.dashboards_quota();
create or replace trigger dashboards_touch before insert or update on public.dashboards
  for each row execute function app.touch_row();
create or replace trigger dashboards_audit after insert or update or delete on public.dashboards
  for each row execute function app.audit_row();

create or replace trigger dashboard_widgets_check before insert on public.dashboard_widgets
  for each row execute function app.dashboard_widgets_check();
create or replace trigger dashboard_widgets_touch before insert or update on public.dashboard_widgets
  for each row execute function app.touch_row();
create or replace trigger dashboard_widgets_audit after insert or update or delete on public.dashboard_widgets
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- public.plans_public: 021405's body plus 'custom_reports' and 'dashboards' (built capabilities of PLAN_CAPABILITIES,
-- after 'orders'; test 344's pin rechecked). Nothing else changes: no new field, table, argument or grant.
-- ----------------------------------------------------------------------------
create or replace function public.plans_public()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'key', p.key,
        'name', p.name_he,
        'price_monthly_agorot', p.price_monthly_agorot,
        'price_annual_agorot', p.price_annual_agorot,
        'price_unit', p.price_unit,
        'availability', p.availability,
        'position', p.position,
        'limits', (
          select coalesce(jsonb_object_agg(l.key, l.value), '{}'::jsonb)
            from jsonb_each(case when jsonb_typeof(p.limits) = 'object' then p.limits else '{}'::jsonb end) l
           where l.key in ('max_users', 'max_records', 'storage_gb')
             and jsonb_typeof(l.value) in ('number', 'null')
        ),
        'features', (
          select coalesce(jsonb_agg(c.key order by c.n), '[]'::jsonb)
            from unnest(array[
              -- landing-capabilities: built, non-core keys of PLAN_CAPABILITIES (unit test compares)
              'products', 'discounts', 'quotes', 'quote_reminders', 'documents', 'payments', 'collection', 'balances',
              'booking_page', 'business_card', 'public_page', 'prefill_links', 'qr_codes', 'site_widget', 'money_waiting',
              'daily_digest',
              'instant_reply', 'goals', 'campaign_costs', 'punch_cards', 'recurring_billing', 'segments', 'auto_reassign',
              'lead_distribution', 'meta_leads', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'orders',
              'custom_reports', 'dashboards',
              'goals_per_rep', 'granular_permissions', 'validation_rules', 'computed_fields', 'branches', 'view_seats', 'remove_built_with'
              -- end landing-capabilities
            ]::text[]) with ordinality c(key, n)
           where jsonb_typeof(p.features) = 'object'
             and p.features -> c.key = 'true'::jsonb
        )
      )
      order by p.position, p.key
    ),
    '[]'::jsonb
  )
  from public.plans p
  where p.availability in ('available', 'coming_soon')
$$;
revoke all on function public.plans_public() from public, anon, authenticated, service_role;
grant execute on function public.plans_public() to anon, authenticated;
