-- RPT-04 completion (wave 4 completion round, item 8): the timeline (public.activities) as a report builder object.
--
-- Why it was left out (021411's header, review H1): public.activities is read through activities_select, whose subject rule
-- app.can_read_activity_subject() is a SQL function with SET search_path, so it is never inlined: every entry runs it, and
-- every run plans and executes up to four lookups of leads / contacts / companies / deals under THEIR policies, whose
-- per-statement sets (app.my_record_orgs(), app.my_read_teams(), the deputy and share sets, the custom role's initplans) are
-- then worked out again for each entry. Measured here before this file (50,000 entries over two years, analyzed): a count of
-- 30 days took about 1 s for the owner and 7.8 s for a member with team visibility, a year 14.7 s and 116 s.
--
-- (1) app.report_builder_activity_rows(org, from, to): security DEFINER, the timeline's row source for the builder only.
--     One indexed range of activities.created_at (activities_org_created_idx (organization_id, created_at)), at most 368 days
--     (22023 otherwise), for a member of the business only (app.is_member, else nothing). It answers ids and codes only:
--     organization_id, id, type, created_by, created_at and the four subject ids; never the body, the metadata or anything
--     else. It applies activities_select's private rule itself (a private entry only to its author, or an owner/admin, worked
--     out once). It does NOT judge the subject: the caller does, under RLS (2). Granted to authenticated only for the invoker
--     run (schema app is not in the API; the pattern of app.order_money_facts / app.invoice_issue_open, accepted there).
-- (2) app.report_builder_object('activity'): its base is activities_select's subject rule written out (keep in step with
--     app.can_read_activity_subject): the entry is on a lead, contact, company or deal that the caller reads, each an EXISTS
--     on the record table by (organization_id, id) inside the invoker statement, so the records' own select policies decide
--     (OPS-09 sets, deputies, shares, a custom role's narrowing, pipeline rules) and their per-statement sets are worked out
--     once for the statement. With 021411's membership check of the run, this is exactly activities_select.
--     Bounded like tasks and meetings: date key `created`, at most 366 days (a number 183 per period), no team, no custom
--     fields.
-- (3) app.report_builder_builtin('activity'): type (the code, a closed list on the screen), author (created_by), record (the
--     kind the entry is on: a lead, else a deal, else a contact, else a company; accepted: an entry on a deal the caller does not
--     read and a contact they do read shows as the deal's, telling only that such a deal link exists) and created.
-- (4) app.report_builder_compile: 021411's body plus one branch: the timeline's `from` is the row source over the period (for
--     a number, its period and the one before).
-- (5) public.custom_report_records: 021629's body plus each timeline item's own fields (`activity`: type, author, at, record),
--     because the timeline has no list export to read its cells from.
-- Measured after (the same data, test 617): see the test's bounds.
--
-- Every statement is safe to run twice. No drops, no row removal.

create or replace function app.report_builder_activity_rows(p_org uuid, p_from timestamptz, p_to timestamptz)
returns table (organization_id uuid, id uuid, type text, created_by uuid, created_at timestamptz,
               lead_id uuid, contact_id uuid, company_id uuid, deal_id uuid)
language plpgsql stable security definer
-- the planner's estimate of the rows a call answers (a function scan defaults to 1,000): a busy business logs a few thousand
-- entries in a report's range, so the record lookups of the invoker run are planned for that size
rows 5000
set search_path = ''
as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean;
begin
  if p_org is null or p_from is null or p_to is null or p_to < p_from or p_to - p_from > interval '368 days' then
    raise exception 'report builder: the timeline range is not valid' using errcode = '22023', hint = 'report_builder:spec';
  end if;
  if not app.is_member(p_org) then
    return;
  end if;
  v_admin := coalesce(app.is_admin(p_org), false);
  return query
    select a.organization_id, a.id, a.type, a.created_by, a.created_at, a.lead_id, a.contact_id, a.company_id, a.deal_id
      from public.activities a
     where a.organization_id = p_org and a.created_at >= p_from and a.created_at < p_to
       and (not a.is_private or a.created_by = v_me or v_admin);
end;
$$;
revoke all on function app.report_builder_activity_rows(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function app.report_builder_activity_rows(uuid, timestamptz, timestamptz) to authenticated;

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
    ('meeting', 'created', 't.created_at', 'date', false, true, false, false, null, null),
    -- the timeline (read through app.report_builder_activity_rows, never public.activities directly; no body, ever)
    ('activity', 'type', 't.type', 'select', true, true, false, false, null, null),
    ('activity', 'author', 't.created_by', 'user', false, true, false, false, '(select x.full_name from public.profiles x where x.id = %1$s)', null),
    -- the record kind the entry is on: a lead, else a deal, else a contact, else a company (an entry on a deal and its contact is
    -- the deal's)
    ('activity', 'record',
      '(case when t.lead_id is not null then ''lead'' when t.deal_id is not null then ''deal'' when t.contact_id is not null then ''contact'' else ''company'' end)',
      'select', true, true, false, false, null,
      '(case %1$s when ''lead'' then 1 when ''contact'' then 2 when ''company'' then 3 when ''deal'' then 4 end)'),
    ('activity', 'created', 't.created_at', 'date', false, true, false, false, null, null)
  ) as v(obj, key, expr, kind, plain, can_group, can_sum, money, label, ord)
  where v.obj = p_object
$$;
revoke all on function app.report_builder_builtin(text) from public, anon;
grant execute on function app.report_builder_builtin(text) to authenticated;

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
    ('meeting', 'meetings', 'not t.is_block', 'starts', false, false, 366),
    -- the timeline: activities_select's subject rule (app.can_read_activity_subject: the entry is on a lead, contact, company
    -- or deal the caller reads), asked here once per statement against the records' own RLS instead of once per entry
    ('activity', 'activities',
      '((t.lead_id is not null and exists (select 1 from public.leads s where s.organization_id = t.organization_id and s.id = t.lead_id))'
      || ' or (t.contact_id is not null and exists (select 1 from public.contacts s where s.organization_id = t.organization_id and s.id = t.contact_id))'
      || ' or (t.company_id is not null and exists (select 1 from public.companies s where s.organization_id = t.organization_id and s.id = t.company_id))'
      || ' or (t.deal_id is not null and exists (select 1 from public.deals s where s.organization_id = t.organization_id and s.id = t.deal_id)))',
      'created', false, false, 366)
  ) as v(obj, table_name, base, date_key, has_team, has_custom, max_days)
  where v.obj = p_object
$$;

revoke all on function app.report_builder_object(text) from public, anon;
grant execute on function app.report_builder_object(text) to authenticated;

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
  v_from_sql text;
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

  -- the timeline is read through its definer row source (one indexed range of activities.created_at, the private rule
  -- applied there), never public.activities itself, whose per-entry policy is too slow at size; the subject rule is in the
  -- object's base. A number reads its period and the one before, so the range covers both.
  if v_object = 'activity' then
    v_from_sql := format('app.report_builder_activity_rows(%L::uuid, %s, %s) t', p_org,
      app.report_builder_day_bound('date', v_from - case when v_view = 'number' then v_to - v_from + 1 else 0 end, v_zone),
      app.report_builder_day_bound('date', v_to + 1, v_zone));
  else
    v_from_sql := format('public.%I t', v_obj.table_name);
  end if;

  return jsonb_build_object(
    'object', v_object,
    'from', v_from_sql,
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
  v_extra text := 'null::jsonb';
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
  -- the timeline has no list export to read its cells from (its per-entry read rule is too slow by id), so each item carries
  -- the entry's own fields here: type, author, when, the record kind (never the body)
  if v ->> 'object' = 'activity' then
    v_extra := format('jsonb_build_object(''type'', t.type, ''author'', t.created_by, ''at'', t.created_at, ''record'', %s)',
      (select b.expr from app.report_builder_builtin('activity') b where b.key = 'record'));
  end if;
  execute format(
    'with r as (select t.id, %4$s as k1, %5$s as k2, %8$s as x, row_number() over (order by %1$s desc nulls last, t.id) as n from %2$s where %3$s '
    || 'order by %1$s desc nulls last, t.id limit 10001), '
    || 'a as (select d.k1, %6$s as l1 from (select distinct r.k1 from r) d), '
    || 'b as (select d.k2, %7$s as l2 from (select distinct r.k2 from r) d) '
    || 'select coalesce(jsonb_agg(jsonb_build_object(''id'', r.id, ''k1'', r.k1::text, ''l1'', a.l1, ''k2'', r.k2::text, ''l2'', b.l2) || case when r.x is null then ''{}''::jsonb else jsonb_build_object(''activity'', r.x) end order by r.n), ''[]''::jsonb) '
    || 'from r left join a on a.k1 is not distinct from r.k1 left join b on b.k2 is not distinct from r.k2',
    v ->> 'date_expr', v ->> 'from', v_where, v_k[1], v_k[2], v_l[1], v_l[2], v_extra) into v_items;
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
