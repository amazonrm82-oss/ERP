-- =============================================================================
-- PRJ-06: budget vs actual on a project: hours and expenses (EXP-01) against what was sold
-- =============================================================================
-- Owner (906) ב (projects and hours), (903) ג (expenses only, with a project link: "קישור לעסקה/פרויקט"). No new plan key: the
-- existing `projects` key (lead's choice); hours need `time_tracking` and expenses `expenses` as before.
--
-- * projects.budget_hours (numeric, 0.01..100,000, two decimals), budget_agorot (1..10^12) and hourly_rate_agorot (1..10^8,
--   the project's price for an hour, used for the hours' worth and as PRJ-05's starting price): insert and update column
--   grants; written under the projects rules (app.can_edit_record, the key). Audited with the row. projects.currency
--   (ILS only, server default, TAX-06) stands next to the amounts.
-- * expenses.project_id: composite FK to projects, ON DELETE SET NULL of the column (not valid here, validated in 021904);
--   insert and update column grants; invoker trigger expenses_project_check: a person links only a project they read
--   (hint expense:project); a new or changed project link needs the
--   `projects` key (hint feature:projects). The expenses' own read and write rules (app.can_view_costs) are unchanged.
-- * public.project_budget(org, project) (INVOKER: what it counts is what the caller reads under RLS): {allowed:false}
--   unless the caller reads the project and the business holds `projects`. It answers the budget; the hours (finished
--   entries the caller reads: total, billable, billed) and `hours_partial` when the project holds hours the caller does
--   not read (app.project_hours_count, definer, a count only, for a caller who reads the project); their worth at the
--   project's hourly rate (null without a rate or while partial); the project's expenses before VAT (amount less its VAT
--   part, unless the business is known not to charge VAT, EXP-02's rule) ONLY while app.can_view_costs and the
--   `expenses` key hold (else null, `costs_shown` false); and what was sold: the project's deal's amount (before VAT, the
--   lines' or the accepted quote's net, DLI-03 / QUO-13) when the caller reads the deal (else null).
-- No statement starts with drop; nothing is deleted; every statement is safe to run twice.

alter table public.projects add column if not exists budget_hours numeric(8, 2);
alter table public.projects add column if not exists budget_agorot bigint;
alter table public.projects add column if not exists hourly_rate_agorot bigint;
-- every amount has its currency next to it (TAX-06; ILS only until DEAL-12); its check is validated in 021904
alter table public.projects add column if not exists currency text not null default 'ILS';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'projects_currency_ils' and conrelid = 'public.projects'::regclass) then
    alter table public.projects add constraint projects_currency_ils check (currency = 'ILS') not valid;
  end if;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'projects_budget_shape' and conrelid = 'public.projects'::regclass) then
    alter table public.projects add constraint projects_budget_shape check (
      (budget_hours is null or budget_hours between 0.01 and 100000)
      and (budget_agorot is null or budget_agorot between 1 and 1000000000000)
      and (hourly_rate_agorot is null or hourly_rate_agorot between 1 and 100000000));
  end if;
end;
$$;

grant insert (budget_hours, budget_agorot, hourly_rate_agorot) on public.projects to authenticated;
grant update (budget_hours, budget_agorot, hourly_rate_agorot) on public.projects to authenticated;

comment on column public.projects.budget_hours is 'PRJ-06: the hours budgeted for the project';
comment on column public.projects.budget_agorot is 'PRJ-06: the money budgeted for the project (agorot, before VAT)';
comment on column public.projects.hourly_rate_agorot is 'PRJ-06: the project''s price for an hour (agorot); the hours'' worth and PRJ-05''s starting price';

-- ----------------------------------------------------------------------------
-- An expense on a project
-- ----------------------------------------------------------------------------
alter table public.expenses add column if not exists project_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'expenses_project_fk' and conrelid = 'public.expenses'::regclass) then
    alter table public.expenses add constraint expenses_project_fk foreign key (organization_id, project_id)
      references public.projects (organization_id, id) on delete set null (project_id) not valid;
  end if;
end;
$$;
create index if not exists expenses_project_idx on public.expenses (organization_id, project_id);
grant insert (project_id) on public.expenses to authenticated;
grant update (project_id) on public.expenses to authenticated;

-- invoker: the project is read under the writer's own RLS, so a project they cannot read is refused as missing
create or replace function app.expenses_project_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' or not app.is_member(new.organization_id) then
    return new;
  end if;
  if new.project_id is not null and (tg_op = 'INSERT' or new.project_id is distinct from old.project_id)
     and not coalesce(app.org_has_feature(new.organization_id, 'projects'), false) then
    raise exception 'projects are not in the plan' using errcode = 'P0001', hint = 'feature:projects';
  end if;
  if new.project_id is not null and (tg_op = 'INSERT' or new.project_id is distinct from old.project_id)
     and not exists (select 1 from public.projects p where p.organization_id = new.organization_id and p.id = new.project_id) then
    raise exception 'the project cannot be linked' using errcode = 'P0001', hint = 'expense:project';
  end if;
  return new;
end;
$$;
revoke all on function app.expenses_project_check() from public, anon;
grant execute on function app.expenses_project_check() to authenticated;
create or replace trigger expenses_project_check before insert or update of project_id on public.expenses
  for each row execute function app.expenses_project_check();

-- ----------------------------------------------------------------------------
-- How many finished hours a project holds (a count only, for a caller who reads the project)
-- ----------------------------------------------------------------------------
create or replace function app.project_hours_count(p_org uuid, p_project uuid) returns bigint
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_project record;
begin
  if auth.uid() is null or not app.is_member(p_org) then
    return null;
  end if;
  select p.owner_id, p.team_id, p.deal_id into v_project from public.projects p where p.organization_id = p_org and p.id = p_project;
  if not found or not app.can_read_record(p_org, v_project.owner_id, v_project.team_id)
     or not coalesce(app.project_deal_scope_ok(p_org, v_project.deal_id, 'view'), false) then
    return null;
  end if;
  return (select count(*) from public.time_entries e
           where e.organization_id = p_org and e.project_id = p_project and e.minutes is not null);
end;
$$;
revoke all on function app.project_hours_count(uuid, uuid) from public, anon, service_role;
grant execute on function app.project_hours_count(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Budget vs actual (invoker)
-- ----------------------------------------------------------------------------
create or replace function public.project_budget(p_org uuid, p_project uuid) returns jsonb
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_project record;
  v_count bigint;
  v_minutes bigint;
  v_billable bigint;
  v_billed bigint;
  v_all bigint;
  v_partial boolean;
  v_costs boolean;
  v_expenses bigint;
  v_expense_count integer;
  v_sold bigint;
  v_worth bigint;
begin
  select p.id, p.deal_id, p.budget_hours, p.budget_agorot, p.hourly_rate_agorot into v_project
    from public.projects p where p.organization_id = p_org and p.id = p_project;
  if not found or not coalesce(app.org_has_feature(p_org, 'projects'), false) then
    return jsonb_build_object('allowed', false);
  end if;

  select count(*), coalesce(sum(e.minutes), 0),
         coalesce(sum(e.minutes) filter (where e.billable), 0),
         coalesce(sum(e.minutes) filter (where e.billed_order_line_id is not null), 0)
    into v_count, v_minutes, v_billable, v_billed
    from public.time_entries e
   where e.organization_id = p_org and e.project_id = p_project and e.minutes is not null;
  v_all := app.project_hours_count(p_org, p_project);
  v_partial := v_all is null or v_all > v_count;
  if v_project.hourly_rate_agorot is not null and not v_partial then
    v_worth := round(v_minutes::numeric * v_project.hourly_rate_agorot / 60)::bigint;
  end if;

  v_costs := coalesce(app.can_view_costs(p_org), false) and coalesce(app.org_has_feature(p_org, 'expenses'), false);
  if v_costs then
    select coalesce(sum(case when app.org_charges_vat(p_org) is distinct from false then x.amount_agorot - x.vat_agorot
                             else x.amount_agorot end), 0),
           count(*)::integer
      into v_expenses, v_expense_count
      from public.expenses x
     where x.organization_id = p_org and x.project_id = p_project;
  end if;

  if v_project.deal_id is not null then
    select d.amount_agorot into v_sold from public.deals d where d.organization_id = p_org and d.id = v_project.deal_id;
  end if;

  return jsonb_build_object(
    'allowed', true,
    'budget_hours', v_project.budget_hours,
    'budget_agorot', v_project.budget_agorot,
    'hourly_rate_agorot', v_project.hourly_rate_agorot,
    'minutes', v_minutes,
    'billable_minutes', v_billable,
    'billed_minutes', v_billed,
    'hours_partial', v_partial,
    'hours_worth_agorot', v_worth,
    'costs_shown', v_costs,
    'expenses_agorot', case when v_costs then v_expenses end,
    'expense_count', case when v_costs then v_expense_count end,
    'sold_agorot', v_sold,
    'currency', 'ILS');
end;
$$;
revoke all on function public.project_budget(uuid, uuid) from public, anon;
grant execute on function public.project_budget(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
