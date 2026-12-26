-- =============================================================================
-- The tickets report (TKT-06)
-- =============================================================================
-- SPEC-ADDITIONS TKT-06: open tickets, response and resolution times, target compliance, by rep and by category.
--
-- * public.report_tickets(org, from, to, owner, category): security INVOKER (RLS decides what is counted, as every
--   report), `jit = off` (the rule for a large invoker report). Tickets created in the period (the business's times as
--   stored, UTC bounds as every report): count, first response and resolution times in wall-clock minutes (average and
--   median; null when nothing was measured), and target compliance against the due times TKT-03 stored: a ticket is
--   measured once it was answered (resolved) or its due time passed, met when the answer (resolution) came at or before it;
--   the rate is null below one measured ticket. Open tickets are the current state (new, open, waiting), whatever the
--   period: by status, by priority, and the ones past a due time now. Rows by owner and by category (its name; a ticket
--   with no category is one row).
-- * public.log_export: 021522's body plus the report key 'tickets', refused without the `tickets` key.
-- * app.scheduled_report_catalog: 021289's body plus the row 'tickets' (a schedule may name it; the key is judged as for quotes).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

create or replace function public.report_tickets(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_owner uuid default null,
  p_category uuid default null
) returns jsonb
language sql stable security invoker
set search_path = ''
set jit = off
as $$
  with base as (
    select t.*
      from public.tickets t
     where t.organization_id = p_org
       and (p_owner is null or t.owner_id = p_owner)
       and (p_category is null or t.category_id = p_category)
  ),
  made as (
    select b.*,
           extract(epoch from (b.first_response_at - b.created_at)) / 60 as response_minutes,
           extract(epoch from (b.resolved_at - b.created_at)) / 60 as resolve_minutes,
           (b.response_due_at is not null and (b.first_response_at is not null or b.response_due_at <= now())) as response_measured,
           (b.response_due_at is not null and b.first_response_at is not null and b.first_response_at <= b.response_due_at) as response_met,
           (b.resolve_due_at is not null and (b.resolved_at is not null or b.resolve_due_at <= now())) as resolve_measured,
           (b.resolve_due_at is not null and b.resolved_at is not null and b.resolved_at <= b.resolve_due_at) as resolve_met
      from base b
     where b.created_at >= p_from and b.created_at < p_to
  ),
  open_now as (
    select b.* from base b where b.status in ('new', 'open', 'waiting')
  ),
  owners as (
    select m.owner_id,
           count(*)::int as created,
           round(avg(m.response_minutes)::numeric, 1)::float8 as avg_response_minutes,
           round(avg(m.resolve_minutes)::numeric, 1)::float8 as avg_resolve_minutes,
           case when count(*) filter (where m.response_measured) = 0 then null
                else round(100.0 * count(*) filter (where m.response_met) / count(*) filter (where m.response_measured), 1)::float8 end as response_rate,
           case when count(*) filter (where m.resolve_measured) = 0 then null
                else round(100.0 * count(*) filter (where m.resolve_met) / count(*) filter (where m.resolve_measured), 1)::float8 end as resolve_rate
      from made m group by m.owner_id
  ),
  owner_open as (
    select o.owner_id, count(*)::int as open_now from open_now o group by o.owner_id
  ),
  cats as (
    select m.category_id,
           count(*)::int as created,
           round(avg(m.response_minutes)::numeric, 1)::float8 as avg_response_minutes,
           round(avg(m.resolve_minutes)::numeric, 1)::float8 as avg_resolve_minutes,
           case when count(*) filter (where m.response_measured) = 0 then null
                else round(100.0 * count(*) filter (where m.response_met) / count(*) filter (where m.response_measured), 1)::float8 end as response_rate,
           case when count(*) filter (where m.resolve_measured) = 0 then null
                else round(100.0 * count(*) filter (where m.resolve_met) / count(*) filter (where m.resolve_measured), 1)::float8 end as resolve_rate
      from made m group by m.category_id
  ),
  cat_open as (
    select o.category_id, count(*)::int as open_now from open_now o group by o.category_id
  )
  select jsonb_build_object(
    'totals', (
      select jsonb_build_object(
        'created', count(*)::int,
        'responded', count(*) filter (where m.first_response_at is not null)::int,
        'resolved', count(*) filter (where m.resolved_at is not null)::int,
        'avg_response_minutes', round(avg(m.response_minutes)::numeric, 1)::float8,
        'median_response_minutes', round((percentile_cont(0.5) within group (order by m.response_minutes))::numeric, 1)::float8,
        'avg_resolve_minutes', round(avg(m.resolve_minutes)::numeric, 1)::float8,
        'median_resolve_minutes', round((percentile_cont(0.5) within group (order by m.resolve_minutes))::numeric, 1)::float8,
        'response_measured', count(*) filter (where m.response_measured)::int,
        'response_met', count(*) filter (where m.response_met)::int,
        'resolve_measured', count(*) filter (where m.resolve_measured)::int,
        'resolve_met', count(*) filter (where m.resolve_met)::int,
        'response_rate', case when count(*) filter (where m.response_measured) = 0 then null
                              else round(100.0 * count(*) filter (where m.response_met) / count(*) filter (where m.response_measured), 1)::float8 end,
        'resolve_rate', case when count(*) filter (where m.resolve_measured) = 0 then null
                             else round(100.0 * count(*) filter (where m.resolve_met) / count(*) filter (where m.resolve_measured), 1)::float8 end
      ) from made m
    ),
    'open', (
      select jsonb_build_object(
        'total', count(*)::int,
        'new', count(*) filter (where o.status = 'new')::int,
        'open', count(*) filter (where o.status = 'open')::int,
        'waiting', count(*) filter (where o.status = 'waiting')::int,
        'urgent', count(*) filter (where o.priority = 'urgent')::int,
        'high', count(*) filter (where o.priority = 'high')::int,
        'normal', count(*) filter (where o.priority = 'normal')::int,
        'low', count(*) filter (where o.priority = 'low')::int,
        'response_overdue', count(*) filter (where o.first_response_at is null and o.response_due_at <= now())::int,
        'resolve_overdue', count(*) filter (where o.resolve_due_at <= now())::int
      ) from open_now o
    ),
    'by_owner', coalesce((
      select jsonb_agg(jsonb_build_object(
               'owner_id', k.owner_id,
               'created', coalesce(w.created, 0),
               'open_now', coalesce(x.open_now, 0),
               'avg_response_minutes', w.avg_response_minutes,
               'avg_resolve_minutes', w.avg_resolve_minutes,
               'response_rate', w.response_rate,
               'resolve_rate', w.resolve_rate)
             order by coalesce(w.created, 0) desc, coalesce(x.open_now, 0) desc, k.owner_id)
        from (select owner_id from owners union select owner_id from owner_open) k
        left join owners w on w.owner_id is not distinct from k.owner_id
        left join owner_open x on x.owner_id is not distinct from k.owner_id
    ), '[]'::jsonb),
    'by_category', coalesce((
      select jsonb_agg(jsonb_build_object(
               'category_id', k.category_id,
               'category_name', c.name,
               'created', coalesce(w.created, 0),
               'open_now', coalesce(x.open_now, 0),
               'avg_response_minutes', w.avg_response_minutes,
               'avg_resolve_minutes', w.avg_resolve_minutes,
               'response_rate', w.response_rate,
               'resolve_rate', w.resolve_rate)
             order by coalesce(w.created, 0) desc, coalesce(x.open_now, 0) desc, c.name nulls last)
        from (select category_id from cats union select category_id from cat_open) k
        left join cats w on w.category_id is not distinct from k.category_id
        left join cat_open x on x.category_id is not distinct from k.category_id
        left join public.ticket_categories c on c.organization_id = p_org and c.id = k.category_id
    ), '[]'::jsonb)
  );
$$;
revoke all on function public.report_tickets(uuid, timestamptz, timestamptz, uuid, uuid) from public, anon;
grant execute on function public.report_tickets(uuid, timestamptz, timestamptz, uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- public.log_export: 021522's body plus the report key 'tickets' (refused without the `tickets` key)
-- ----------------------------------------------------------------------------
create or replace function public.log_export(
  p_org uuid,
  p_kind text,
  p_report text,
  p_rows integer,
  p_format text default 'csv'
) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_role public.membership_role := app.role_in(p_org);
begin
  if p_kind = 'full' then
    if v_role is distinct from 'owner' then
      raise exception 'the full export is for the owner' using errcode = '42501';
    end if;
  elsif p_kind = 'report' then
    if not app.can_export(p_org) then
      raise exception 'export is for owners, admins, team managers and members with the export permission' using errcode = '42501';
    end if;
    -- the report keys of src/features/reports/definitions.ts; keep the two in step
    if p_report is null or p_report not in ('sources', 'funnel', 'response', 'reps', 'activity', 'forecast', 'lost', 'cycle', 'stuck', 'revenue', 'meetings', 'referrals', 'products', 'categories', 'profit', 'quotes', 'source_revenue', 'debt_aging', 'collection', 'recurring', 'campaign_roi', 'punch_cards', 'recurring_billing', 'ad_performance', 'tickets') then
      raise exception 'invalid export' using errcode = '22023';
    end if;
    -- DLI-06: gross profit carries costs
    if p_report = 'profit' and not app.can_view_costs(p_org) then
      raise exception 'the gross profit report is for those who may see costs' using errcode = '42501';
    end if;
    -- QUO-17: the quotes report belongs to the quotes capability
    if p_report = 'quotes' and not app.org_has_feature(p_org, 'quotes') then
      raise exception 'quotes are not in this plan' using errcode = 'P0001', hint = 'feature:quotes';
    end if;
    -- SEG-03 (owner (61) ב): the campaign ROI report belongs to the campaign_costs capability
    if p_report = 'campaign_roi' and not app.org_has_feature(p_org, 'campaign_costs') then
      raise exception 'campaign costs are not in this plan' using errcode = 'P0001', hint = 'feature:campaign_costs';
    end if;
    -- PKG-07: the punch cards report belongs to the punch_cards capability
    if p_report = 'punch_cards' then
      -- owner (118) ב: the report is for owners, admins and managers by role (an export grant alone is not enough)
      if coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin', 'manager') then
        raise exception 'the punch cards report is for owners, admins and managers' using errcode = '42501';
      end if;
      if not app.org_has_feature(p_org, 'punch_cards') then
        raise exception 'punch cards are not in this plan' using errcode = 'P0001', hint = 'feature:punch_cards';
      end if;
    end if;
    -- SUB-05 (owner (356) ב): the recurring billing report is for owners, admins and managers by role, with its plan key
    if p_report = 'recurring_billing' then
      if coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin', 'manager') then
        raise exception 'the recurring billing report is for owners, admins and managers' using errcode = '42501';
      end if;
      if not app.org_has_feature(p_org, 'recurring_billing') then
        raise exception 'recurring billing is not in this plan' using errcode = 'P0001', hint = 'feature:recurring_billing';
      end if;
    end if;
    -- ADS-04 / ADS-06: the ad performance report is for owners and admins, with its plan key
    if p_report = 'ad_performance' then
      if not app.is_admin(p_org) then
        raise exception 'the ad performance report is for owners and admins' using errcode = '42501';
      end if;
      if not app.org_has_feature(p_org, 'ad_platforms') then
        raise exception 'ad platforms are not in this plan' using errcode = 'P0001', hint = 'feature:ad_platforms';
      end if;
    end if;
    -- TKT-06: the tickets report belongs to the tickets capability
    if p_report = 'tickets' and not app.org_has_feature(p_org, 'tickets') then
      raise exception 'support tickets are not in this plan' using errcode = 'P0001', hint = 'feature:tickets';
    end if;
    -- BAL-03: debt aging is for those who open a ledger (BAL-01's rule), with its three keys
    if p_report = 'debt_aging' then
      if not app.can_record_payments(p_org) then
        raise exception 'debt aging is for those who record payments' using errcode = '42501';
      end if;
      if not app.org_has_feature(p_org, 'balances') then
        raise exception 'balances are not in this plan' using errcode = 'P0001', hint = 'feature:balances';
      end if;
      if not (app.org_has_feature(p_org, 'documents') and app.org_has_feature(p_org, 'payments')) then
        raise exception 'documents and payments are not in this plan' using errcode = 'P0001', hint = 'feature:payments';
      end if;
    end if;
    -- COL-06: the collection report is for those who open the collection screen (BAL-01's rule), with its three keys
    if p_report = 'collection' then
      if not app.can_record_payments(p_org) then
        raise exception 'the collection report is for those who record payments' using errcode = '42501';
      end if;
      if not app.org_has_feature(p_org, 'collection') then
        raise exception 'collection is not in this plan' using errcode = 'P0001', hint = 'feature:collection';
      end if;
      if not (app.org_has_feature(p_org, 'documents') and app.org_has_feature(p_org, 'payments')) then
        raise exception 'documents and payments are not in this plan' using errcode = 'P0001', hint = 'feature:payments';
      end if;
    end if;
  else
    raise exception 'invalid export' using errcode = '22023';
  end if;
  if p_rows is null or p_rows < 0 or p_rows > 10000000 then
    raise exception 'invalid export' using errcode = '22023';
  end if;
  -- RPT-02: the file formats of a report export; a PDF only for a report (the full export is a zip)
  if p_format is null or p_format not in ('csv', 'xlsx', 'pdf') or (p_format = 'pdf' and p_kind <> 'report') then
    raise exception 'invalid export' using errcode = '22023';
  end if;
  -- RPT-02 (owner, 1 November 2026, answer (4) א): a report's PDF is made on our server for every export, never stored, and
  -- counts one production in max_pdf_per_month (app.pdf_take: limit:max_pdf_per_month, rate:pdf, the 80% notice). Taken in
  -- the same statement as the audit entry, so a refused export counts nothing and leaves no entry.
  if p_format = 'pdf' then
    perform app.pdf_take(p_org);
  end if;

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (
    p_org, auth.uid(), 'export',
    case p_kind when 'full' then 'full_export' else 'reports' end,
    null,
    jsonb_build_object('kind', p_kind, 'rows', p_rows, 'format', case p_kind when 'full' then 'zip' else p_format end)
      || case when p_kind = 'report' then jsonb_build_object('report', p_report) else '{}'::jsonb end
  );
end;
$$;
revoke all on function public.log_export(uuid, text, text, integer, text) from public, anon;
grant execute on function public.log_export(uuid, text, text, integer, text) to authenticated;

notify pgrst, 'reload schema';

-- ----------------------------------------------------------------------------
-- app.scheduled_report_catalog(): 021289's body plus the tickets report (RPT-03: a schedule may name every report
-- definition that is not for owners and admins only). Its plan key is judged when queued and when composed, like quotes.
-- ----------------------------------------------------------------------------
create or replace function app.scheduled_report_catalog()
returns table (report_key text, has_period boolean, features text[], restricted boolean, module text, costs boolean)
language sql immutable
set search_path = ''
as $$
  values
    -- scheduled-report-catalog
    ('sources', true, '{}'::text[], false, 'leads', false),
    ('funnel', true, '{}'::text[], false, null, false),
    ('response', true, '{}'::text[], false, 'leads', false),
    ('reps', true, '{}'::text[], false, null, false),
    ('activity', true, '{}'::text[], false, null, false),
    ('forecast', false, '{}'::text[], false, null, false),
    ('lost', true, '{}'::text[], false, null, false),
    ('cycle', true, '{}'::text[], false, null, false),
    ('stuck', false, '{}'::text[], false, null, false),
    ('revenue', true, '{}'::text[], false, null, false),
    ('source_revenue', true, '{}'::text[], false, null, false),
    ('campaign_roi', true, '{campaign_costs}'::text[], true, null, true),
    ('products', true, '{}'::text[], false, null, false),
    ('recurring', true, '{}'::text[], false, null, false),
    ('categories', true, '{}'::text[], true, null, true),
    ('profit', true, '{}'::text[], true, null, true),
    ('meetings', true, '{}'::text[], false, null, false),
    ('referrals', true, '{}'::text[], false, null, false),
    ('quotes', true, '{quotes}'::text[], false, null, false),
    ('debt_aging', false, '{balances,documents,payments}'::text[], true, null, false),
    ('collection', true, '{collection,documents,payments}'::text[], true, null, false),
    ('punch_cards', false, '{punch_cards}'::text[], true, null, false),
    ('recurring_billing', true, '{recurring_billing}'::text[], true, null, false),
    ('tickets', true, '{tickets}'::text[], false, null, false)
    -- end scheduled-report-catalog
$$;
revoke all on function app.scheduled_report_catalog() from public, anon, authenticated, service_role;
