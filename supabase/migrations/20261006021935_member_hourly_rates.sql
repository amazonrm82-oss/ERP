-- =============================================================================
-- PRJ-05, owner's answers of 28 December 2026: (1010) ב one billing line per employee; (1019) ב an hourly rate per employee,
-- seen and edited only by owners and admins, the line priced by the rate in force on the day the hours were logged; (1020) ב
-- the employee's first name only on the line
-- =============================================================================
-- * public.member_hourly_rates: one employee's hourly price (agorot, 1..10^8, ILS next to it) from a day on
--   (effective_from), one row per business, member and day, so the history stays and the rate of any day is the row with the
--   latest effective_from on or before it (lead's choice over a snapshot on each time entry: a rate set late still prices the
--   hours not billed yet, and no time-entry writer changes). Composite FK to memberships (organization_id, user_id), ON
--   DELETE CASCADE. RLS: every verb only for app.is_admin (owners and admins by role; a support session reads nothing,
--   app.role_in answers viewer there) - the narrowest rule that is "owners and admins"; app.can_view_costs would add managers
--   and the PRM-01 grant. Writes also need a writable business. Column grants: insert (organization_id, user_id,
--   rate_agorot, effective_from), update (rate_agorot, effective_from), select, delete. Audited (app.audit_row); touch_row.
--   Definer check trigger member_hourly_rates_check (outsider guard first): adding or changing a rate needs the `projects`
--   key (hint feature:projects; removal never); the day is 2000-01-01..today + 366 in the business zone (hint
--   hourly_rate:day).
-- * app.project_bill_groups(org, project, entries) (definer, granted to authenticated for public.project_bill_hours only;
--   it judges again by itself): for a caller who reads the project (app.can_read_record and app.project_deal_scope_ok
--   'view'), the given entries of that project, finished, billable, not billed and within the caller's reach
--   (app.time_entry_access); anything else hint project_bill:entries. It answers one row per person and rate: the person's
--   first name (app.signup_first_name over profiles.full_name: first word, at most 40 characters, no link, "@", "://",
--   control, bidi or invisible character; else "עובד/ת"), the employee's rate in force on each entry's day (null when the
--   employee has none), the minutes, the entry ids and the days. A member who bills therefore learns only the rate of the
--   hours they bill, which the order line shows anyway (the line's unit price is read by whoever reads the order: accepted,
--   noted).
-- * public.project_bill_hours (021901's signature; the typed price may now be null): one line per employee and rate, named
--   "שעות עבודה: <project> · <first name>", quantity = those minutes / 60 rounded to three decimals, priced by the
--   employee's rate of the day; hours with no employee rate take the typed price, else the project's hourly rate
--   (projects.hourly_rate_agorot, PRJ-06), else are refused (hint project_bill:no_rate). Each line is marked through
--   app.project_hours_mark (021901, unchanged). Answers order_id, line_id (the first), line_ids, lines, entries, minutes.
-- The FK is added with the table (an empty new table); no constraint is added not valid.
-- No statement starts with drop; nothing is deleted; every statement is safe to run twice.

create table if not exists public.member_hourly_rates (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  user_id          uuid not null,
  rate_agorot      bigint not null check (rate_agorot between 1 and 100000000),
  currency         text not null default 'ILS' check (currency = 'ILS'),
  effective_from   date not null check (effective_from >= date '2000-01-01'),
  created_by       uuid default auth.uid() references auth.users (id) on delete set null,
  updated_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint member_hourly_rates_once unique (organization_id, user_id, effective_from),
  constraint member_hourly_rates_member_fk foreign key (organization_id, user_id)
    references public.memberships (organization_id, user_id) on delete cascade
);

comment on table public.member_hourly_rates is
  'PRJ-05 (1019) ב: an employee''s hourly price from a day on (owners and admins only); prices the billed hours of that day';

alter table public.member_hourly_rates enable row level security;
revoke all on public.member_hourly_rates from anon, authenticated;
grant select, delete on public.member_hourly_rates to authenticated;
grant insert (organization_id, user_id, rate_agorot, effective_from) on public.member_hourly_rates to authenticated;
grant update (rate_agorot, effective_from) on public.member_hourly_rates to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'member_hourly_rates' and policyname = 'member_hourly_rates_select') then
    create policy member_hourly_rates_select on public.member_hourly_rates for select to authenticated
      using (app.is_admin(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'member_hourly_rates' and policyname = 'member_hourly_rates_insert') then
    create policy member_hourly_rates_insert on public.member_hourly_rates for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'member_hourly_rates' and policyname = 'member_hourly_rates_update') then
    create policy member_hourly_rates_update on public.member_hourly_rates for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'member_hourly_rates' and policyname = 'member_hourly_rates_delete') then
    create policy member_hourly_rates_delete on public.member_hourly_rates for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger member_hourly_rates_touch before insert or update on public.member_hourly_rates
  for each row execute function app.touch_row();
create or replace trigger member_hourly_rates_audit after insert or update or delete on public.member_hourly_rates
  for each row execute function app.audit_row();

-- A person's rate: the key and the day (outsider guard first, so a non-member gets RLS's plain answer)
create or replace function app.member_hourly_rates_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_zone text;
begin
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if auth.uid() is not null
     and (tg_op = 'INSERT' or new.rate_agorot is distinct from old.rate_agorot or new.effective_from is distinct from old.effective_from)
     and not coalesce(app.org_has_feature(new.organization_id, 'projects'), false) then
    raise exception 'projects are not in the plan' using errcode = 'P0001', hint = 'feature:projects';
  end if;
  select o.timezone into v_zone from public.organizations o where o.id = new.organization_id;
  if new.effective_from > (now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date + 366 then
    raise exception 'the day is too far ahead' using errcode = 'P0001', hint = 'hourly_rate:day';
  end if;
  return new;
end;
$$;
revoke all on function app.member_hourly_rates_check() from public, anon, authenticated, service_role;
create or replace trigger member_hourly_rates_check before insert or update on public.member_hourly_rates
  for each row execute function app.member_hourly_rates_check();

-- ----------------------------------------------------------------------------
-- The hours to bill, by person and rate of the day (definer, judged again by itself)
-- ----------------------------------------------------------------------------
create or replace function app.project_bill_groups(p_org uuid, p_project uuid, p_entries uuid[])
returns table (user_id uuid, first_name text, rate_agorot bigint, minutes bigint, ids uuid[], date_from date, date_to date)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_project record;
  v_count integer;
begin
  if auth.uid() is null or not app.is_member(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_entries is null or cardinality(p_entries) = 0 or cardinality(p_entries) > 500 then
    raise exception 'pick the hours to bill' using errcode = 'P0001', hint = 'project_bill:entries';
  end if;
  select p.owner_id, p.team_id, p.deal_id into v_project
    from public.projects p where p.organization_id = p_org and p.id = p_project;
  if not found or not app.can_read_record(p_org, v_project.owner_id, v_project.team_id)
     or not coalesce(app.project_deal_scope_ok(p_org, v_project.deal_id, 'view'), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select count(*) into v_count
    from public.time_entries e
   where e.organization_id = p_org and e.id = any(p_entries) and e.project_id = p_project
     and e.billable and e.minutes is not null and e.running_since is null and e.billed_order_line_id is null
     and app.time_entry_access(p_org, e.user_id);
  if v_count <> (select count(distinct x) from unnest(p_entries) x) then
    raise exception 'some hours cannot be billed' using errcode = 'P0001', hint = 'project_bill:entries';
  end if;
  return query
    with priced as (
      select e.user_id, e.minutes, e.id, e.entry_date,
             (select r.rate_agorot from public.member_hourly_rates r
               where r.organization_id = p_org and r.user_id = e.user_id and r.effective_from <= e.entry_date
               order by r.effective_from desc limit 1) as rate
        from public.time_entries e
       where e.organization_id = p_org and e.id = any(p_entries)
    ), grouped as (
      select pc.user_id, pc.rate, sum(pc.minutes)::bigint as minutes, array_agg(pc.id order by pc.id) as ids,
             min(pc.entry_date) as date_from, max(pc.entry_date) as date_to
        from priced pc
       group by pc.user_id, pc.rate
    )
    select g.user_id, coalesce(app.signup_first_name(pr.full_name), 'עובד/ת'), g.rate, g.minutes, g.ids, g.date_from, g.date_to
      from grouped g
      left join public.profiles pr on pr.id = g.user_id
     order by 2, g.user_id, g.date_from, g.rate nulls last;
end;
$$;
revoke all on function app.project_bill_groups(uuid, uuid, uuid[]) from public, anon, service_role;
grant execute on function app.project_bill_groups(uuid, uuid, uuid[]) to authenticated;

-- ----------------------------------------------------------------------------
-- Billing the hours: one line per employee and rate (021901's body; the price and the lines changed)
-- ----------------------------------------------------------------------------
create or replace function public.project_bill_hours(p_org uuid, p_project uuid, p_entries uuid[], p_unit_price_agorot bigint,
                                                    p_order uuid default null)
returns jsonb
language plpgsql volatile security invoker
set search_path = ''
as $$
declare
  v_project record;
  v_wanted integer;
  v_count integer;
  v_minutes bigint;
  v_order uuid := p_order;
  v_order_row record;
  v_position integer;
  v_line uuid;
  v_lines uuid[] := '{}'::uuid[];
  v_group record;
  v_hours numeric;
  v_price bigint;
begin
  if p_entries is null or cardinality(p_entries) = 0 or cardinality(p_entries) > 500 then
    raise exception 'pick the hours to bill' using errcode = 'P0001', hint = 'project_bill:entries';
  end if;
  -- owner (1019) ב: the typed price fills only hours with no employee rate, and may be left out
  if p_unit_price_agorot is not null and (p_unit_price_agorot < 0 or p_unit_price_agorot > 100000000) then
    raise exception 'the hourly price is not valid' using errcode = 'P0001', hint = 'project_bill:price';
  end if;
  -- the project the caller reads (RLS, the restrictive policies included)
  select p.id, p.name, p.deal_id, p.contact_id, p.company_id, p.hourly_rate_agorot into v_project
    from public.projects p where p.organization_id = p_org and p.id = p_project;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'projects'), false) then
    raise exception 'projects are not in the plan' using errcode = 'P0001', hint = 'feature:projects';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'time_tracking'), false) then
    raise exception 'time tracking is not in the plan' using errcode = 'P0001', hint = 'feature:time_tracking';
  end if;
  -- the entries the caller reads, of this project, finished, billable and not billed
  select count(distinct x) into v_wanted from unnest(p_entries) x;
  select count(*), coalesce(sum(e.minutes), 0)
    into v_count, v_minutes
    from public.time_entries e
   where e.organization_id = p_org and e.id = any(p_entries) and e.project_id = p_project
     and e.billable and e.minutes is not null and e.running_since is null and e.billed_order_line_id is null;
  if v_count <> v_wanted or v_minutes <= 0 then
    raise exception 'some hours cannot be billed' using errcode = 'P0001', hint = 'project_bill:entries';
  end if;
  -- every group has a price before anything is written
  if exists (select 1 from app.project_bill_groups(p_org, p_project, p_entries) g
              where coalesce(g.rate_agorot, p_unit_price_agorot, v_project.hourly_rate_agorot) is null) then
    raise exception 'some hours have no hourly rate' using errcode = 'P0001', hint = 'project_bill:no_rate';
  end if;

  if v_order is null then
    if v_project.deal_id is null and v_project.contact_id is null and v_project.company_id is null then
      raise exception 'the project has no customer' using errcode = 'P0001', hint = 'project_bill:no_customer';
    end if;
    -- a new draft on the project's deal, else its contact, else its company (the order's own rules fill the rest)
    if v_project.deal_id is not null then
      insert into public.orders (organization_id, deal_id) values (p_org, v_project.deal_id) returning id into v_order;
    elsif v_project.contact_id is not null then
      insert into public.orders (organization_id, contact_id) values (p_org, v_project.contact_id) returning id into v_order;
    else
      insert into public.orders (organization_id, company_id) values (p_org, v_project.company_id) returning id into v_order;
    end if;
  else
    select o.id, o.status, o.deal_id, o.contact_id, o.company_id into v_order_row
      from public.orders o where o.organization_id = p_org and o.id = v_order;
    if not found or v_order_row.status <> 'draft'
       or not (case when v_project.deal_id is not null then v_order_row.deal_id = v_project.deal_id
                    when v_project.contact_id is not null then v_order_row.contact_id = v_project.contact_id
                    when v_project.company_id is not null then v_order_row.company_id = v_project.company_id
                    else false end) then
      raise exception 'pick a draft order of the project''s customer' using errcode = 'P0001', hint = 'project_bill:order';
    end if;
  end if;

  select coalesce(max(l.position), -1) + 1 into v_position
    from public.order_lines l where l.organization_id = p_org and l.order_id = v_order;

  -- owner (1010) ב / (1019) ב / (1020) ב: one line per employee and rate of the day, the employee's first name
  for v_group in select * from app.project_bill_groups(p_org, p_project, p_entries) loop
    v_hours := round(v_group.minutes::numeric / 60, 3);
    if v_hours <= 0 then
      raise exception 'too few minutes to bill' using errcode = 'P0001', hint = 'project_bill:entries';
    end if;
    v_price := coalesce(v_group.rate_agorot, p_unit_price_agorot, v_project.hourly_rate_agorot);
    insert into public.order_lines (organization_id, order_id, position, name, description, quantity, unit_price_agorot,
                                    vat_exempt, billing, price_source)
    values (p_org, v_order, least(v_position, 100000),
            left('שעות עבודה: ' || v_project.name || ' · ' || v_group.first_name, 300),
            case when v_group.date_from = v_group.date_to then 'שעות מ-' || to_char(v_group.date_from, 'DD/MM/YYYY')
                 else 'שעות מ-' || to_char(v_group.date_from, 'DD/MM/YYYY') || ' עד ' || to_char(v_group.date_to, 'DD/MM/YYYY') end,
            v_hours, v_price, false, 'one_time', 'manual')
    returning id into v_line;
    perform app.project_hours_mark(p_org, v_line, v_group.ids);
    v_lines := v_lines || v_line;
    v_position := v_position + 1;
  end loop;

  return jsonb_build_object('order_id', v_order, 'line_id', v_lines[1], 'line_ids', to_jsonb(v_lines),
                            'lines', cardinality(v_lines), 'entries', v_count, 'minutes', v_minutes);
end;
$$;
revoke all on function public.project_bill_hours(uuid, uuid, uuid[], bigint, uuid) from public, anon;
grant execute on function public.project_bill_hours(uuid, uuid, uuid[], bigint, uuid) to authenticated;

notify pgrst, 'reload schema';
